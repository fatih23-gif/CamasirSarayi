const test = require("node:test");
const assert = require("node:assert/strict");
const { advance, change } = require("./laundry");
const { laundry, advanceDorms } = require("./service");

const minute = 60_000;
const reminderScope = {
  dormId: "test", key: "fixture-scope",
  forDorm: id => (machine, uid) => id === "test" && machine.id === "washer" &&
    machine.uid === "student" && ["student", "admin"].includes(uid),
};
const allowed = reminderScope.forDorm("test");
function fixture(end) {
  const member = role => ({ role, status: "ACTIVE" });
  return {
    active: true, name: "Test", rooms: [{ id: "room" }],
    members: { admin: member("ADMIN"), student: member("STUDENT"), next: member("STUDENT") },
    queue: [{ uid: "next", room: "room" }], history: [], audit: [], inbox: [], faults: [],
    machines: [{ id: "washer", room: "room", name: "Test", status: "RUNNING",
      uid: "student", start: end - minute, end, claimId: "local-wash", minutes: 1 }],
  };
}

test("10 dakika sınırı, tek hatırlatma ve fiziksel onay olmadan sıra tahsis edilmiyor", () => {
  const end = Date.now();
  const state = fixture(end);
  advance(state, end + 10 * minute - 1, allowed);
  assert.equal(state.inbox.length, 1);
  advance(state, end + 10 * minute, allowed);
  advance(state, end + 11 * minute, allowed);
  assert.deepEqual(state.inbox.slice(0, 2).map(({ uid, kind }) => [uid, kind]),
    [["admin", "unload-review"], ["student", "unload-reminder"]]);
  assert.equal(state.inbox.length, 3);
  assert.equal(state.machines[0].status, "AWAITING_UNLOAD");
  assert.equal(state.queue.length, 1);
  change(state, "admin", "machineOperation", { id: "washer", operation: "unload",
    start: end - minute, claimId: "local-wash" }, end + 11 * minute);
  advance(state, end + 11 * minute, allowed);
  assert.equal(state.machines[0].uid, "next");
  assert.equal(state.machines[0].expires, end + 16 * minute);
  assert.equal(state.machines[0].unloadRemindedAt, undefined);
});

test("zamanında öğrenci onayı hatırlatmayı önler", () => {
  const end = Date.now();
  const state = fixture(end);
  state.queue = [];
  advance(state, end);
  assert.throws(() => change(state, "next", "unload", { id: "washer" }, end));
  change(state, "student", "unload", { id: "washer" }, end + minute);
  advance(state, end + 20 * minute);
  assert.equal(state.machines[0].status, "AVAILABLE");
  assert.equal(state.history.length, 1);
  assert.ok(!state.inbox.some(item => item.kind === "unload-reminder"));
});

test("Cron servis akışı kontrol zamanını saklar ve FCM olayını yalnız bir kez yazar", async () => {
  const end = Date.now() - minute;
  const docs = new Map([["dorms/test", fixture(end)]]);
  const db = {
    listDueDorms: async at => docs.get("dorms/test").nextChangeAt <= at ? [{ id: "test" }] : [],
    runTransaction: async work => {
      const updates = new Map();
      const result = await work({
        get: async path => structuredClone(docs.get(path)),
        set: (path, value) => updates.set(path, value),
      });
      for (const [path, value] of updates) docs.set(path, value);
      return result;
    },
  };
  await laundry(db, { auth: { uid: "student", token: { email_verified: true } },
    reminderScope, data: { action: "status", dormId: "test" } });
  assert.equal(docs.get("dorms/test").nextChangeAt, end + 10 * minute);
  // Move the fixture's wash end and its index into the past to exercise the next Cron pass.
  docs.get("dorms/test").machines[0].end -= 15 * minute;
  docs.get("dorms/test").nextChangeAt -= 15 * minute;
  await advanceDorms(db, { persistPush: true, reminderScope });
  await advanceDorms(db, { persistPush: true, reminderScope });
  const events = [...docs.entries()].filter(([key]) => key.startsWith("pushOutbox/"));
  assert.equal(events.length, 1);
  assert.equal(events[0][1].kind, "unload-reminder");
  assert.equal(events[0][1].uid, "student");
  assert.equal(docs.get("dorms/test").nextChangeAt, docs.get("dorms/test").machines[0].end + 120 * minute);
});


test("eski kayıt yalnız test yurdunda indekslenir ve yeniden başlatmada tekrarlanmaz", async () => {
  const { indexLegacyUnloadStep } = require("./service");
  const end = Date.now() - 11 * minute;
  const legacy = fixture(end);
  legacy.machines[0].status = "AWAITING_UNLOAD";
  const docs = new Map([["dorms/test", legacy], ["dorms/foreign", structuredClone(legacy)]]);
  const restart = () => ({
    get: async key => structuredClone(docs.get(key)),
    listDueDorms: async now => docs.get("dorms/test").nextChangeAt <= now ? [{ id: "test" }] : [],
    runTransaction: async work => {
      const writes = new Map();
      const result = await work({
        get: async key => structuredClone(docs.get(key)),
        set: (key, value) => writes.set(key, value),
      });
      for (const [key, value] of writes) docs.set(key, value);
      return result;
    },
  });
  await indexLegacyUnloadStep(restart());
  assert.equal(docs.get("dorms/test").nextChangeAt, undefined);
  await indexLegacyUnloadStep(restart(), reminderScope);
  assert.equal(docs.get("dorms/test").nextChangeAt, end + 10 * minute);
  assert.equal(docs.get("dorms/foreign").nextChangeAt, undefined);
  await advanceDorms(restart(), { persistPush: true, reminderScope });
  await indexLegacyUnloadStep({ get: restart().get, runTransaction: () => assert.fail("İndeks hazır") }, reminderScope);
  assert.equal([...docs.keys()].filter(path => path.startsWith("pushOutbox/")).length, 1);
  assert.equal(docs.get("dorms/test").machines[0].status, "AWAITING_UNLOAD");
});

test("kapalı, bozuk veya kapsam dışı ayarda hatırlatma çıkmaz, diğer FCM olayları sürer", async () => {
  const { unloadReminderScope } = await import("../worker/unload-reminder-scope.mjs");
  const { sendPush } = await import("../worker/push.mjs");
  const raw = JSON.stringify({ dormId: "test", machineId: "washer", studentUid: "student", adminUid: "admin" });
  for (const [config, dorm, machine, uid] of [
    [undefined, "test", "washer", "student"], ["{", "test", "washer", "student"],
    [raw, "foreign", "washer", "student"], [raw, "test", "other", "student"], [raw, "test", "washer", "next"],
  ]) {
    const end = Date.now() - 11 * minute;
    const state = fixture(end);
    Object.assign(state.machines[0], { id: machine, uid });
    const scope = unloadReminderScope(config);
    await laundry({ runTransaction: work => work({ get: async () => state, set() {} }) }, {
      auth: { uid: "student", token: { email_verified: true } }, data: { dormId: dorm, action: "status" },
      reminderScope: scope,
    });
    assert.deepEqual(state.inbox.map(item => item.kind), ["wash-complete"]);
    assert.equal(state.nextChangeAt, end + 120 * minute);
  }
  const end = Date.now() - 11 * minute;
  const state = fixture(end);
  state.members.otherAdmin = { role: "ADMIN", status: "ACTIVE" };
  advance(state, Date.now(), unloadReminderScope(raw).forDorm("test"));
  assert.deepEqual(state.inbox.filter(item => item.kind === "unload-review").map(item => item.uid), ["admin"]);
  const checked = [];
  await sendPush({ getMany: async () => [{ enabled: true, dormId: "test" }] },
    { FCM_SERVICE_ACCOUNT: "{}" }, async () => assert.fail("Ağ çağrısı olmamalı"), "test", [
      { id: "blocked", dormId: "test", kind: "unload-reminder", uid: "student", machineId: "washer" },
      { id: "old", kind: "claim", uid: "student", get expires() { checked.push("claim"); return 0; } },
    ]);
  assert.deepEqual(checked, ["claim"]);
});

test("özel test yurdu yalnız üç aktif üyeye görünür, dışarıdan makine ve kayıt isteği reddedilir", async () => {
  const state = fixture(Date.now());
  state.week5TestOnly = true;
  const normal = { ...fixture(Date.now()), name: "Normal yurt" };
  const db = {
    listDorms: async () => [{ id: "test", data: state }, { id: "normal", data: normal }],
    runTransaction: async work => work({ get: async () => structuredClone(state), set() {} }),
  };
  const act = (uid, action, args = {}) => laundry(db, {
    auth: { uid, token: { email_verified: true } },
    data: { dormId: "test", action, ...args },
  });
  for (const uid of ["admin", "student", "next"]) {
    assert.deepEqual((await act(uid, "catalog")).dorms.map(item => item.id), ["test", "normal"]);
    assert.equal((await act(uid, "status")).machines[0].id, "washer");
  }
  assert.deepEqual((await act("outside", "catalog")).dorms.map(item => item.id), ["normal"]);
  for (const action of ["status", "join", "enroll", "machineOperation"]) {
    await assert.rejects(act("outside", action, { id: "washer" }), { code: "permission-denied" });
  }
  await assert.rejects(act("admin", "member", { uid: "outside", status: "ACTIVE" }), { code: "permission-denied" });
});

test("genel mod eski kayıtları sırayla indeksler ve önceki Android ile uyumlu bildirim gönderir", async () => {
  const { configuredUnloadReminderScope } = await import("../worker/unload-reminder-scope.mjs");
  const { sendPush } = await import("../worker/push.mjs");
  const { indexLegacyUnloadStep } = require("./service");
  const { generateKeyPairSync } = require("node:crypto");
  const end = Date.now() - 11 * minute;
  const item = fixture(end);
  item.machines[0].status = "AWAITING_UNLOAD";
  const docs = new Map([["dorms/a", item], ["dorms/b", structuredClone(item)]]);
  const db = {
    get: async key => structuredClone(docs.get(key)),
    runTransaction: async work => work({
      get: async key => structuredClone(docs.get(key)),
      nextDormId: async after => ["a", "b"].find(id => !after || id > after),
      set: (key, value) => docs.set(key, value),
    }),
  };
  const mode = { UNLOAD_REMINDER_MODE: "general" };
  const scope = configuredUnloadReminderScope(mode);
  await indexLegacyUnloadStep(db, scope);
  assert.equal(docs.get("dorms/a").nextChangeAt, end + 10 * minute);
  assert.equal(docs.get("dorms/b").nextChangeAt, undefined);
  await indexLegacyUnloadStep(db, scope);
  assert.equal(docs.get("dorms/b").nextChangeAt, end + 10 * minute);
  await indexLegacyUnloadStep(db, scope);
  assert.equal(docs.get("workerMaintenance/week5UnloadIndex").done, true);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = { ...mode, FIREBASE_PROJECT_ID: "general-fixture", FCM_SERVICE_ACCOUNT: JSON.stringify({
    project_id: "general-fixture", client_email: "test@example.invalid", private_key_id: "general-fixture",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  }) };
  const sent = [];
  const transport = async (url, options) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "fixture", expires_in: 3600 });
    sent.push(JSON.parse(options.body).message.data);
    return Response.json({});
  };
  await sendPush({ getMany: async () => [{ enabled: true, dormId: "b", near: false, installation: "fixture", token: "fixture" }] },
    env, transport, "b", [
      { id: "reminder", uid: "student", dormId: "b", kind: "unload-reminder", title: "Çamaşırların hazır", at: Date.now() },
      { id: "claim", uid: "student", dormId: "b", kind: "claim", at: Date.now() },
    ]);
  assert.deepEqual(sent.map(({ id, kind }) => [id, kind]), [["reminder", "near"], ["claim", "claim"]]);
  assert.equal(sent[0].title, "Çamaşırların hazır");
});
