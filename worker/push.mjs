import { accessToken } from "./firestore.mjs";
import { configuredUnloadReminderScope } from "./unload-reminder-scope.mjs";

export async function updatePush(store, auth, data) {
  const { action, dormId, installation, token, near } = data;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(dormId || "") ||
      typeof installation !== "string" || !/^[a-f0-9-]{36}$/.test(installation)) return false;
  const path = "pushDevices/" + auth.uid;
  const retired = path + "/retired/" + installation;
  return store.runTransaction(async tx => {
    if (action === "pushUnregister") {
      const current = await tx.get(path);
      tx.set(retired, { at: Date.now() });
      if (current?.installation === installation) tx.set(path, { installation, enabled: false });
      return true;
    }
    if (!auth.token.email_verified || typeof token !== "string" || !/^[\w:-]{20,2048}$/.test(token)) return false;
    if (await tx.get(retired)) return false;
    const dorm = await tx.get("dorms/" + dormId);
    const member = dorm?.members?.[auth.uid];
    if (!dorm?.active || !["STUDENT", "ADMIN"].includes(member?.role) || member.status !== "ACTIVE") return false;
    tx.set(path, { installation, dormId, token, near: near === true, role: member.role, enabled: true });
    return true;
  });
}

export function classifyFcmFailure(status, error) {
  const fcmError = error?.error?.details?.find(detail =>
    detail["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError");
  const fcmCode = fcmError?.errorCode || "";
  const rpcStatus = error?.error?.status || "";
  if (status === 400 && rpcStatus === "INVALID_ARGUMENT") {
    return { permanent: true, code: "INVALID_ARGUMENT" };
  }
  if (status === 403 && fcmCode === "SENDER_ID_MISMATCH") {
    return { permanent: true, code: "SENDER_ID_MISMATCH" };
  }
  if (status === 404 && (fcmCode === "UNREGISTERED" || rpcStatus === "NOT_FOUND")) {
    return { permanent: true, code: "UNREGISTERED" };
  }
  if (status === 429) return { permanent: false, code: fcmCode || "QUOTA_EXCEEDED" };
  if (status >= 500 && status <= 504) return { permanent: false, code: fcmCode || rpcStatus || "UNAVAILABLE" };
  return { permanent: false, code: fcmCode || rpcStatus || ("HTTP_" + status) };
}

export async function sendPush(store, env, fetcher, dormId, events, retryTimes = new Map(), failureStatuses = new Map()) {
  const delivered = new Set();
  if (!env.FCM_SERVICE_ACCOUNT) return delivered;
  try {
    const recipients = [...new Set(events.map(item => item.uid))];
    const docs = await store.getMany(recipients.map(uid => "pushDevices/" + uid));
    const devices = new Map(recipients.map((uid, index) => [uid, docs[index]]));
    const url = "https://fcm.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/messages:send";
    const reminderScope = configuredUnloadReminderScope(env);
    for (const event of events) {
      if (event.kind === "unload-reminder" && !reminderScope?.permitsPush(event)) {
        delivered.add(event.id);
        continue;
      }
      const device = devices.get(event.uid);
      if (!device?.enabled || device.dormId !== dormId || (event.kind === "near" && !device.near)) {
        delivered.add(event.id);
        continue;
      }
      const expires = event.expires ?? event.at + (event.kind === "claim" ? 300000 : 600000);
      const ttl = Math.floor((expires - Date.now()) / 1000);
      if (ttl <= 0) {
        delivered.add(event.id);
        continue;
      }
      try {
        const bearer = await accessToken(env, fetcher, true);
        const result = await fetcher(url, {
          method: "POST", signal: AbortSignal.timeout(4000),
          headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
          body: JSON.stringify({ message: {
            token: device.token,
            android: { priority: "HIGH", ttl: ttl + "s" },
            data: { uid: event.uid, dormId, installation: device.installation, id: event.id || crypto.randomUUID(),
              kind: event.kind === "unload-reminder" && reminderScope?.legacyWireFormat ? "near" : event.kind,
              title: event.kind === "claim" ? "Sıra sana geldi" : event.title,
              body: event.body, expires: String(expires) },
          } }),
        });
        if (result.ok) delivered.add(event.id);
        else {
          const error = [400, 403, 404].includes(result.status) ? await result.json().catch(() => null) : null;
          const verdict = classifyFcmFailure(result.status, error);
          if (verdict.permanent) {
            // This event cannot be sent as-is. Leave the device registration intact.
            delivered.add(event.id);
          } else {
            failureStatuses.set(event.id, result.status);
          }
          const retryAfter = result.headers.get("Retry-After");
          if (retryAfter) {
            const delay = /^\d+$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
            if (Number.isFinite(delay)) retryTimes.set(event.id, delay);
          }
          console.warn("FCM gönderimi başarısız", result.status, verdict.permanent ? "PERMANENT_STOP" : "TRANSIENT_RETRY", verdict.code);
        }
      } catch {
        console.warn("FCM gönderimi tamamlanamadı");
      }
    }
  } catch {
    console.warn("Bildirim alıcıları yüklenemedi");
  }
  return delivered;
}

const leaseMs = 120000;
export const pushBatchSize = 6;

// The lease is committed before any FCM call. A failed acknowledgement leaves
// the same event ID available after the lease, so Android can deduplicate it.
export async function drainPush(store, env, fetcher, ids, now = Date.now()) {
  const paths = [...new Set(ids)].slice(0, pushBatchSize).map(id => "pushOutbox/" + id);
  if (!paths.length) return;
  const lease = crypto.randomUUID();
  const events = await store.runTransaction(async tx => {
    const leased = [];
    const pending = await tx.getMany(paths);
    for (const [index, event] of pending.entries()) {
      if (!event || event.dueAt > now) continue;
      const path = paths[index];
      if (event.expires <= now) {
        tx.delete(path);
        continue;
      }
      const next = { ...event, lease, dueAt: Math.min(now + leaseMs, event.expires), attempts: event.attempts + 1 };
      tx.set(path, next);
      leased.push(next);
    }
    return leased;
  });
  if (!events.length) return;
  const done = new Set();
  const retryTimes = new Map();
  const failureStatuses = new Map();
  const byDorm = Map.groupBy(events, event => event.dormId);
  for (const [dorm, items] of byDorm) {
    for (const id of await sendPush(store, env, fetcher, dorm, items, retryTimes, failureStatuses)) done.add(id);
  }
  await store.runTransaction(async tx => {
    const current = await tx.getMany(events.map(event => "pushOutbox/" + event.id));
    for (const event of current) {
      if (!event || event.lease !== lease) continue;
      const path = "pushOutbox/" + event.id;
      if (done.has(event.id)) tx.delete(path);
      else {
        const delay = Math.min(120000, 60000 * 2 ** Math.min(event.attempts - 1, 1));
        const retryAt = Math.max(Date.now() + delay, retryTimes.get(event.id) || 0);
        const lastStatus = failureStatuses.get(event.id);
        tx.set(path, {
          ...event,
          lease: "",
          dueAt: Math.min(retryAt, event.expires),
          ...(lastStatus ? { lastStatus } : {}),
        });
      }
    }
  });
}
