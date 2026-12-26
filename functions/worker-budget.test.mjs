import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { requestBudget } from "../worker/request-budget.mjs";
import { firestoreStore } from "../worker/firestore.mjs";
import { classifyFcmFailure, drainPush } from "../worker/push.mjs";
import { createRateLimiter } from "../worker/rate-limit.mjs";
import { createWorker } from "../worker/index.mjs";
import service from "./service.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const credential = (id) => JSON.stringify({
  client_email: "test@example.invalid", private_key_id: id, private_key: privateKey, project_id: "test-project",
});
const env = { FIREBASE_PROJECT_ID: "test-project", FIRESTORE_SERVICE_ACCOUNT: credential("budget-db"),
  FCM_SERVICE_ACCOUNT: credential("budget-fcm") };

function memoryStore(entries = []) {
  const docs = new Map(entries);
  let tail = Promise.resolve();
  return {
    docs,
    getMany: async paths => paths.map(path => structuredClone(docs.get(path))),
    runTransaction(work) {
      const current = tail.then(async () => {
        const writes = new Map();
        const read = path => structuredClone(docs.get(path));
        const result = await work({
          get: async path => read(path),
          getMany: async paths => paths.map(read),
          set: (path, value) => writes.set(path, value),
          delete: path => writes.set(path, undefined),
        });
        for (const [path, value] of writes) {
          if (value === undefined) docs.delete(path);
          else docs.set(path, value);
        }
        return result;
      });
      tail = current.catch(() => {});
      return current;
    },
  };
}

test("ortak bütçe, iki alt akış dahil en fazla 40 gerçek çağrı yapar", async () => {
  let calls = 0;
  const total = requestBudget(async (_url, options) => {
    calls++;
    assert.equal(options.redirect, "manual");
  });
  const scheduler = requestBudget(total.fetch, 18);
  for (let i = 0; i < 18; i++) await scheduler.fetch("https://example.invalid/firestore");
  await assert.rejects(scheduler.fetch("https://example.invalid/firestore"), /BUDGET/);
  for (let i = 0; i < 22; i++) await total.fetch("https://example.invalid/fcm");
  await assert.rejects(total.fetch("https://example.invalid/oauth"), /BUDGET/);
  assert.equal(calls, 40);
});

test("OAuth, Firestore işlem tekrarı ve rollback aynı bütçeden sayılır", async () => {
  const calls = [];
  const budget = requestBudget(async url => {
    calls.push(url);
    if (url.includes("oauth2")) return Response.json({ access_token: "mock", expires_in: 3600 });
    if (url.endsWith(":beginTransaction")) return Response.json({ transaction: "test-tx" });
    if (url.endsWith(":commit")) return Response.json({ error: { status: "ABORTED" } }, { status: 409 });
    return Response.json({});
  }, 6);
  const store = firestoreStore(env, budget.fetch);
  await assert.rejects(store.runTransaction(tx => tx.set("dorms/sample", { active: true })), /BUDGET/);
  assert.equal(calls.length, 6);
  assert.equal(calls.filter(url => url.endsWith(":beginTransaction")).length, 2);
  assert.equal(calls.filter(url => url.endsWith(":rollback")).length, 1);
  assert.equal(calls.filter(url => url.includes("oauth2")).length, 1);
});

test("haftalık özet geçmişi değiştirmeden Firestore alan maskesiyle yazılır", async () => {
  const calls = [];
  const statsEnv = { ...env, FIRESTORE_SERVICE_ACCOUNT: credential("stats-db") };
  const budget = requestBudget(async (url, options) => {
    const action = url.split(":").at(-1);
    calls.push(action);
    const body = JSON.parse(typeof options.body === "string" ? options.body : "null");
    if (url.includes("oauth2")) return Response.json({ access_token: "mock", expires_in: 3600 });
    if (action === "beginTransaction") return Response.json({ transaction: "stats-tx" });
    if (action === "batchGet") {
      assert.deepEqual(body.mask.fieldPaths, ["usageSummary"]);
      return Response.json([{ found: { name: body.documents[0], fields: {} } }]);
    }
    assert.equal(action, "commit");
    assert.equal(body.transaction, "stats-tx");
    assert.equal(body.writes.length, 1);
    assert.deepEqual(body.writes[0].updateMask, { fieldPaths: ["usageSummary"] });
    assert.deepEqual(body.writes[0].currentDocument, { exists: true });
    assert.deepEqual(Object.keys(body.writes[0].update.fields), ["usageSummary"]);
    return Response.json({});
  });
  await firestoreStore(statsEnv, budget.fetch).runTransaction(async tx => {
    await tx.get("dorms/sample", ["usageSummary"]);
    tx.patch("dorms/sample", { usageSummary: { version: 1, weeks: {} } });
  });
  assert.equal(calls.length, 4);
});

test("geçmiş yanıtı byte sınırını aşınca işlem yazmadan kapatılır", async () => {
  const calls = [];
  const statsEnv = { ...env, FIRESTORE_SERVICE_ACCOUNT: credential("stats-limit-db") };
  const budget = requestBudget(async url => {
    const action = url.split(":").at(-1);
    calls.push(action);
    if (url.includes("oauth2")) return Response.json({ access_token: "mock", expires_in: 3600 });
    if (action === "beginTransaction") return Response.json({ transaction: "stats-tx" });
    if (action === "batchGet") return new Response("x".repeat(2048));
    assert.equal(action, "rollback");
    return Response.json({});
  });
  const store = firestoreStore(statsEnv, budget.fetch);
  await assert.rejects(store.runTransaction(tx => tx.get("dorms/sample", ["history"], { maxBytes: 1024 })),
    { diagnostic: "USAGE_PREP_LIMIT" });
  assert.deepEqual(calls.slice(1), ["beginTransaction", "batchGet", "rollback"]);
});

test("tur bütçesi bitince bekleyen yurtlar değişmeden kalır ve sonraki turlarda işlenir", async () => {
  const now = Date.now();
  const student = { status: "ACTIVE", role: "STUDENT" };
  const rows = Array.from({ length: 19 }, (_, i) => ["dorms/d" + i, {
    active: true, nextChangeAt: now - 1000 + i, members: { next: student },
    rooms: [{ id: "room" }], queue: [{ uid: "next", room: "room" }], inbox: [],
    machines: [{ id: "m", name: "Makine", status: "CLAIMED", room: "room", expires: now - 100 }],
  }]);
  const store = memoryStore(rows);
  store.listDueDorms = async time => [...store.docs.entries()]
    .filter(([path, data]) => path.startsWith("dorms/") && data.nextChangeAt <= time)
    .sort((a, b) => a[1].nextChangeAt - b[1].nextChangeAt)
    .slice(0, 16).map(([path]) => ({ id: path.split("/")[1] }));
  for (let round = 0; round < 4; round++) {
    let left = 5;
    await service.advanceDorms(store, { persistPush: true, canContinue: () => left-- > 0 });
    assert.equal(rows.filter(([path]) => store.docs.get(path).machines[0].uid === "next").length,
      Math.min(19, (round + 1) * 5));
  }
  assert.equal([...store.docs.keys()].filter(path => path.startsWith("pushOutbox/")).length, 19);
});

test("eşzamanlı gönderenler aynı olayı kiralayamaz ve 429 sonrası olay aynı kimlikle korunur", async () => {
  const now = Date.now();
  const event = { id: "event", uid: "student", dormId: "dorm", kind: "claim", title: "Hak", body: "Makine",
    at: now, dueAt: now, expires: now + 300000, attempts: 0 };
  const path = "pushOutbox/event";
  const store = memoryStore([[path, event], ["pushDevices/student", {
    enabled: true, dormId: "dorm", installation: "test", token: "mock-device",
  }]]);
  const sent = [];
  const fetcher = async (url, options) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "mock", expires_in: 3600 });
    sent.push(JSON.parse(options.body).message.data.id);
    return sent.length === 1 ? new Response(null, { status: 429, headers: { "Retry-After": "90" } }) : Response.json({});
  };
  await Promise.all([
    drainPush(store, env, fetcher, ["event"], now),
    drainPush(store, env, fetcher, ["event"], now),
  ]);
  assert.deepEqual(sent, ["event"]);
  assert.equal(store.docs.get(path).attempts, 1);
  const retryAt = store.docs.get(path).dueAt;
  assert.ok(retryAt >= now + 90000);
  await drainPush(store, env, fetcher, ["event"], retryAt - 1);
  assert.deepEqual(sent, ["event"]);
  await drainPush(store, env, fetcher, ["event"], retryAt);
  assert.deepEqual(sent, ["event", "event"]);
  assert.equal(store.docs.has(path), false);
});

test("kalıcı FCM hatası tekrar edilmez ve diğer cihazın gönderimi tamamlanır", async () => {
  const now = Date.now();
  const ids = ["bad", "mismatch", "good", "temporary"];
  const store = memoryStore(ids.flatMap(id => [
    ["pushOutbox/" + id, { id, uid: id, dormId: "dorm", kind: "queue", title: "Test", body: "Test",
      at: now, dueAt: now, expires: now + 300000, attempts: 0 }],
    ["pushDevices/" + id, { enabled: true, dormId: "dorm", installation: id, token: id }],
  ]));
  const sent = [];
  const fetcher = async (url, options) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "mock", expires_in: 3600 });
    const { token } = JSON.parse(options.body).message;
    sent.push(token);
    if (token === "bad") return Response.json({ error: { status: "INVALID_ARGUMENT" } }, { status: 400 });
if (token === "mismatch") {
  return Response.json({
    error: {
      status: "PERMISSION_DENIED",
      details: [{
        "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
        errorCode: "SENDER_ID_MISMATCH",
      }],
    },
  }, { status: 403 });
}
    if (token === "temporary") return new Response(null, { status: 503 });
    return Response.json({});
  };
  await drainPush(store, env, fetcher, ids, now);
const actual = {
  badQueued: store.docs.has("pushOutbox/bad"),
  mismatchQueued: store.docs.has("pushOutbox/mismatch"),
  goodQueued: store.docs.has("pushOutbox/good"),
  temporaryQueued: store.docs.has("pushOutbox/temporary"),
  sent,
};

assert.deepEqual(actual, {
  badQueued: false,
  mismatchQueued: false,
  goodQueued: false,
  temporaryQueued: true,
  sent: ids,
});

assert.equal(store.docs.get("pushDevices/bad").token, "bad");
assert.equal(store.docs.get("pushDevices/mismatch").token, "mismatch");
});

test("süresi geçmiş hak FCM'ye gönderilmez, eski kayıt sonraki işleri engellemez", async () => {  const now = Date.now();
  const path = "pushOutbox/late";
  const store = memoryStore([[path, { id: "late", dueAt: now - 100, expires: now - 1 }]]);
  await drainPush(store, env, () => assert.fail("FCM called"), ["late"], now);
  assert.equal(store.docs.has(path), false);
});

test("FCM 400/403/404 kalıcı durur, 429/503 geçici olarak lastStatus ile tekrar denenir", async () => {
  assert.equal(classifyFcmFailure(400, { error: { status: "INVALID_ARGUMENT" } }).permanent, true);
  assert.equal(classifyFcmFailure(403, { error: { details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "SENDER_ID_MISMATCH" }] } }).permanent, true);
  assert.equal(classifyFcmFailure(404, { error: { details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } }).permanent, true);
  assert.equal(classifyFcmFailure(404, { error: { status: "NOT_FOUND" } }).permanent, true);
  assert.equal(classifyFcmFailure(429, null).permanent, false);
  assert.equal(classifyFcmFailure(503, null).permanent, false);

  const now = Date.now();
  const store = memoryStore([
    ["pushOutbox/gone", { id: "gone", uid: "u404", dormId: "dorm", kind: "queue", title: "Test", body: "404",
      at: now, dueAt: now, expires: now + 300000, attempts: 0 }],
    ["pushDevices/u404", { enabled: true, dormId: "dorm", installation: "i404", token: "unregistered-token" }],
    ["pushOutbox/flaky", { id: "flaky", uid: "u503", dormId: "dorm", kind: "queue", title: "Test", body: "503",
      at: now, dueAt: now, expires: now + 300000, attempts: 0 }],
    ["pushDevices/u503", { enabled: true, dormId: "dorm", installation: "i503", token: "flaky-token" }],
  ]);
  let flakyCalls = 0;
  const fetcher = async (url, options) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "mock", expires_in: 3600 });
    const { token } = JSON.parse(options.body).message;
    if (token === "unregistered-token") {
      return Response.json({
        error: {
          status: "NOT_FOUND",
          details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }],
        },
      }, { status: 404 });
    }
    flakyCalls++;
    return flakyCalls === 1 ? new Response(null, { status: 503 }) : Response.json({ name: "ok" });
  };
  await drainPush(store, env, fetcher, ["gone", "flaky"], now);
  assert.equal(store.docs.has("pushOutbox/gone"), false);
  assert.equal(store.docs.get("pushDevices/u404").token, "unregistered-token");
  assert.equal(store.docs.has("pushOutbox/flaky"), true);
  assert.equal(store.docs.get("pushOutbox/flaky").attempts, 1);
  assert.equal(store.docs.get("pushOutbox/flaky").lastStatus, 503);
  const retryAt = store.docs.get("pushOutbox/flaky").dueAt;
  assert.ok(retryAt >= now + 60000);
  await drainPush(store, env, fetcher, ["flaky"], retryAt);
  assert.equal(flakyCalls, 2);
  assert.equal(store.docs.has("pushOutbox/flaky"), false);
});

test("hız sınırlayıcı IP taşmasını, tekrarlı yazmayı ve kullanıcı yazma sınırını engeller", () => {
  let clock = 1_000_000;
  const limiter = createRateLimiter({ now: () => clock, ipLimit: 3, userWriteLimit: 2, windowMs: 60_000, repeatCooldownMs: 2_000 });
  assert.equal(limiter.checkIp("198.51.100.10").ok, true);
  assert.equal(limiter.checkIp("198.51.100.10").ok, true);
  assert.equal(limiter.checkIp("198.51.100.10").ok, true);
  const ipBlocked = limiter.checkIp("198.51.100.10");
  assert.equal(ipBlocked.ok, false);
  assert.ok(ipBlocked.retryAfter >= 1);

  assert.equal(limiter.checkUserAction("u1", "status").ok, true);
  assert.equal(limiter.checkUserAction("u1", "status").ok, true);
  assert.equal(limiter.checkUserAction("u1", "join").ok, true);
  assert.equal(limiter.checkUserAction("u1", "join").ok, false);
  clock += 2_500;
  assert.equal(limiter.checkUserAction("u1", "join").ok, true);
  clock += 2_500;
  assert.equal(limiter.checkUserAction("u1", "leave").ok, false);
  clock += 60_000;
  assert.equal(limiter.checkIp("198.51.100.10").ok, true);
  assert.equal(limiter.checkUserAction("u1", "leave").ok, true);
});

test("Worker IP hız sınırında kimlik doğrulamaya gitmeden 429 ve Retry-After döner", async () => {
  let fetched = 0;
  const worker = createWorker(async () => {
    fetched++;
    return Response.json({ error: { message: "INVALID_ID_TOKEN" } }, { status: 400 });
  }, { rateLimit: { ipLimit: 1, windowMs: 60_000 } });
  const makeReq = () => new Request("https://worker.example/laundry", {
    method: "POST",
    headers: { "CF-Connecting-IP": "203.0.113.5", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "status" }),
  });
  const first = await worker.fetch(makeReq(), env);
  assert.equal(first.status, 401);
  const second = await worker.fetch(makeReq(), env);
  assert.equal(second.status, 429);
  assert.ok(Number(second.headers.get("Retry-After")) >= 1);
  assert.equal(fetched, 0);
});
