const test = require("node:test");
const assert = require("node:assert/strict");
const { estimateWait } = require("./wait-estimate");
const { laundry } = require("./service");

const room = "main";
const student = { status: "ACTIVE", role: "STUDENT" };
const history = [20, 30, 60].map(minutes => ({ machineId: "washer", minutes }));

test("sıra öncesi ve kişisel tahmin farklı sayıda öğrenci kullanır", () => {
  const machines = [{ id: "washer", room, status: "RUNNING", end: 720_000 }];
  const queue = [{ uid: "first", room }, { uid: "second", room }];
  assert.deepEqual(estimateWait(machines, queue, history, room, "first", 0), { kind: "range", min: 12, max: 20 });
  assert.deepEqual(estimateWait(machines, queue, history, room, "second", 0), { kind: "range", min: 32, max: 88 });
  assert.deepEqual(estimateWait(machines, queue, history, room, "third", 0), { kind: "range", min: 52, max: 156 });
  assert.equal(estimateWait(machines, queue, [], room, "second", 0).kind, "unknown");
});

test("boşaltma bekleyen, arızalı veya başka salondaki makine boş sayılmaz", () => {
  const machines = [
    { id: "1", room, status: "AWAITING_UNLOAD" },
    { id: "2", room, status: "OUT_OF_SERVICE" },
    { id: "3", room: "other", status: "AVAILABLE" },
  ];
  assert.equal(estimateWait(machines, [], [], room, "first", 0).kind, "unknown");
  machines.push({ id: "4", room, status: "AVAILABLE" });
  assert.equal(estimateWait(machines, [], [], room, "first", 0).kind, "available");
});

test("üç olay commit sonrasında doğru öğrenciye bildirilir, yalnız bitiş boşaltma sayılmaz", async () => {
  let state = {
    active: true, name: "Test", rooms: [{ id: room }], members: { first: student, second: student },
    machines: [{ id: "washer", room, name: "Makine 1", status: "AVAILABLE" }],
    queue: [], history: [], inbox: [], audit: [], faults: [],
  };
  const events = [];
  let inTransaction = false;
  const db = { async runTransaction(work) {
    let next;
    inTransaction = true;
    try {
      const result = await work({ get: async () => structuredClone(state), set: (_, value) => { next = value; } });
      if (next) state = next;
      return result;
    } finally { inTransaction = false; }
  } };
  const act = (uid, action, args = {}) => laundry(db, {
    auth: { uid, token: { email_verified: true } }, data: { dormId: "test", action, ...args },
    onPush: (dormId, items) => {
      assert.equal(inTransaction, false);
      assert.equal(dormId, "test");
      events.push(...items.map(item => [item.uid, item.kind]));
    },
  });
  await act("first", "join", { room });
  await act("second", "join", { room });
  await act("first", "start", { id: "washer", minutes: 30 });
  state.machines[0].end = Date.now() - 1000;
  await act("first", "status");
  assert.deepEqual(events, [["first", "queue"], ["first", "claim"], ["second", "queue"]]);
  assert.equal(state.machines[0].status, "AWAITING_UNLOAD");
  await act("first", "unload", { id: "washer" });
  await act("second", "status");
  assert.deepEqual(events.slice(3), [["first", "unloaded"], ["second", "claim"]]);
});

test("cihaz kaydı yurda bağlıdır, çıkış eski cihaz oturumunun yeniden kaydolmasını engeller", async () => {
  const { updatePush } = await import("../worker/push.mjs");
  const docs = new Map([["dorms/test", { active: true, members: { first: student } }]]);
  const store = { runTransaction: work => work({
    get: async path => docs.get(path),
    set: (path, value) => docs.set(path, value),
  }) };
  const auth = { uid: "first", token: { email_verified: true } };
  const registration = {
    action: "pushRegister", dormId: "test", token: "mock-device-token-with-enough-characters",
    installation: "b6a07990-5f1a-4439-8859-13d0e3f85521", near: true,
  };
  assert.equal(await updatePush(store, { ...auth, uid: "other" }, registration), false);
  assert.equal(await updatePush(store, auth, { ...registration, dormId: "other" }), false);
  assert.equal(await updatePush(store, auth, registration), true);
  assert.equal(await updatePush(store, auth, { ...registration, action: "pushUnregister" }), true);
  assert.equal(docs.get("pushDevices/first").enabled, false);
  assert.equal(await updatePush(store, auth, registration), false);
});

test("FCM HTTP v1 yalnız doğru yurdun etkin cihazlarına gönderir ve hatayı yutabilir", async () => {
  const { generateKeyPairSync } = require("node:crypto");
  const { sendPush } = await import("../worker/push.mjs");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const env = { FIREBASE_PROJECT_ID: "test-project", FCM_SERVICE_ACCOUNT: JSON.stringify({
    project_id: "test-project", client_email: "test@example.invalid", private_key_id: "test-only", private_key: privateKey,
  }) };
  const device = { enabled: true, dormId: "test", token: "test-token", installation: "test-install", near: false };
  const store = { getMany: async () => [device, { ...device, dormId: "other" }, { ...device, enabled: false }] };
  const sent = [];
  const fetcher = async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "test-bearer", expires_in: 3600 });
    }
    assert.equal(url, "https://fcm.googleapis.com/v1/projects/test-project/messages:send");
    assert.equal(options.headers.Authorization, "Bearer test-bearer");
    sent.push(JSON.parse(options.body).message);
    return new Response(null, { status: 503 });
  };
  const event = { id: "event", at: Date.now(), title: "Test", body: "Test" };
  await sendPush(store, env, fetcher, "test", [
    { ...event, uid: "first", kind: "near" },
    { ...event, uid: "first", kind: "claim" },
    { ...event, uid: "second", kind: "claim" },
    { ...event, uid: "third", kind: "claim" },
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].data.uid, "first");
  assert.equal(sent[0].data.id, "event");
  assert.ok(Number.parseInt(sent[0].android.ttl) <= 300);
});
