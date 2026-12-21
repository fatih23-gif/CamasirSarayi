const test = require("node:test");
const assert = require("node:assert/strict");
const { estimateQueueSchedule } = require("./wait-estimate");
const { advance, change } = require("./laundry");
const { laundry, advanceDorms } = require("./service");

const room = "main";
const student = { status: "ACTIVE", role: "STUDENT" };
const admin = { status: "ACTIVE", role: "ADMIN" };
const history = [30, 40, 50, 60].map(minutes => ({ machineId: "m1", minutes }));

test("boş makine varsa sıraya girmeden hemen kullanılabilir tahmini döner", () => {
  const machines = [{ id: "m1", room, status: "AVAILABLE" }];
  const res = estimateQueueSchedule(machines, [], history, room, "s1", 1_000_000);
  assert.equal(res.kind, "available");
  assert.equal(res.estimatedMinutes, 0);
  assert.equal(res.nextFreeMinutes, 0);
  assert.equal(res.inQueue, false);
});

test("kalan süre ve kuyruk konumuna göre kişisel ve sıra öncesi tahmini artar", () => {
  const now = 1_000_000;
  const machines = [{ id: "m1", room, status: "RUNNING", end: now + 15 * 60_000, minutes: 45 }];
  const queue = [{ uid: "s1", room }, { uid: "s2", room }];

  const first = estimateQueueSchedule(machines, queue, history, room, "s1", now);
  const second = estimateQueueSchedule(machines, queue, history, room, "s2", now);
  const newcomer = estimateQueueSchedule(machines, queue, history, room, "s3", now);

  assert.equal(first.kind, "estimate");
  assert.equal(first.inQueue, true);
  assert.equal(first.position, 1);
  assert.equal(first.ahead, 0);
  assert.equal(first.nextFreeMinutes, 15);
  assert.equal(first.estimatedMinutes, 19);
  assert.equal(first.expectedAt, now + 19 * 60_000);

  assert.equal(second.position, 2);
  assert.equal(second.ahead, 1);
  assert.ok(second.estimatedMinutes > first.estimatedMinutes);

  assert.equal(newcomer.inQueue, false);
  assert.equal(newcomer.position, 3);
  assert.equal(newcomer.ahead, 2);
  assert.ok(newcomer.estimatedMinutes > second.estimatedMinutes);
});

test("boşaltma bekleyen ve hak ayrılmış makineler ile az geçmişli yurtta varsayılan tahmin üretilir", () => {
  const now = 2_000_000;
  const machines = [
    { id: "m1", room, status: "AWAITING_UNLOAD", minutes: 40 },
    { id: "m2", room, status: "CLAIMED", expires: now + 3 * 60_000, minutes: 40 },
    { id: "m3", room, status: "OUT_OF_SERVICE" },
  ];
  const res = estimateQueueSchedule(machines, [{ uid: "s1", room }], [], room, "s2", now);
  assert.equal(res.kind, "estimate");
  assert.equal(res.source, "default");
  assert.ok(res.nextFreeMinutes > 0);
  assert.ok(res.estimatedMinutes >= res.minMinutes && res.estimatedMinutes <= res.maxMinutes);
});

test("service state yanıtı öğrenciye queueForecasts döner, yöneticiye gereksiz alan eklemez", async () => {
  const now = Date.now();
  let state = {
    active: true, name: "Test Yurdu",
    rooms: [{ id: room, name: "Salon 1" }],
    members: { s1: student, a1: admin },
    machines: [{ id: "m1", room, name: "Makine 1", status: "RUNNING", uid: "s1", start: now - 10 * 60_000, end: now + 20 * 60_000, minutes: 30 }],
    queue: [], history: [], inbox: [], audit: [], faults: [],
  };
  const db = {
    async runTransaction(work) {
      let next;
      const result = await work({ get: async () => structuredClone(state), set: (_, v) => { next = v; } });
      if (next) state = next;
      return result;
    },
  };
  const studentRes = await laundry(db, { auth: { uid: "s1", token: { email_verified: true } }, data: { dormId: "d1", action: "status" } });
  assert.equal(studentRes.queueForecasts[room].kind, "estimate");
  assert.ok(studentRes.queueForecasts[room].estimatedMinutes >= 20);

  const adminRes = await laundry(db, { auth: { uid: "a1", token: { email_verified: true } }, data: { dormId: "d1", action: "status" } });
  assert.equal(adminRes.queueForecasts, undefined);
});

test("2 saatten uzun boşaltılmayan makinede anormal durum işaretlenir, yöneticiye tek bildirim gider ve boşaltınca temizlenir", () => {
  const start = 10_000_000;
  const end = start + 40 * 60_000;
  const state = {
    rooms: [{ id: room }],
    members: { s1: student, a1: admin },
    machines: [{ id: "m1", room, name: "Makine 1", status: "AWAITING_UNLOAD", uid: "s1", claimId: "c1", start, end, minutes: 40 }],
    queue: [], history: [], inbox: [], audit: [], faults: [],
  };

  advance(state, end + 119 * 60_000);
  assert.equal(state.machines[0].anomalySuspected, undefined);
  assert.equal(state.inbox.filter(item => item.kind === "anomaly-alert").length, 0);

  advance(state, end + 120 * 60_000);
  assert.equal(state.machines[0].anomalySuspected, true);
  assert.equal(state.machines[0].anomalyReason, "IDLE_OVER_2H");
  assert.equal(state.inbox.filter(item => item.kind === "anomaly-alert" && item.uid === "a1").length, 1);

  advance(state, end + 150 * 60_000);
  assert.equal(state.inbox.filter(item => item.kind === "anomaly-alert").length, 1);

  change(state, "s1", "unload", { id: "m1" }, end + 151 * 60_000);
  assert.equal(state.machines[0].anomalySuspected, undefined);
  assert.equal(state.machines[0].anomalyAt, undefined);
  assert.equal(state.machines[0].status, "AVAILABLE");
});

test("2 saati aşan uzun çalışmada anormal makine şüphesi işaretlenir", () => {
  const start = 20_000_000;
  const state = {
    rooms: [{ id: room }],
    members: { s1: student, a1: admin },
    machines: [{ id: "m1", room, name: "Makine 2", status: "RUNNING", uid: "s1", start, end: start + 180 * 60_000, minutes: 180 }],
    queue: [], history: [], inbox: [], audit: [], faults: [],
  };

  advance(state, start + 119 * 60_000);
  assert.equal(state.machines[0].anomalySuspected, undefined);

  advance(state, start + 121 * 60_000);
  assert.equal(state.machines[0].anomalySuspected, true);
  assert.equal(state.machines[0].anomalyReason, "LONG_RUNNING_OVER_2H");
  assert.equal(state.inbox.filter(item => item.kind === "anomaly-alert" && item.uid === "a1").length, 1);
});

test("Cron akışı 2 saatlik anormal durumda yönetici için pushOutbox FCM kaydı oluşturur", async () => {
  const now = Date.now();
  const docs = new Map([["dorms/d1", {
    active: true, name: "Test Yurdu",
    rooms: [{ id: room }],
    members: { s1: student, a1: admin },
    machines: [{ id: "m1", room, name: "Makine 1", status: "AWAITING_UNLOAD", uid: "s1", start: now - 160 * 60_000, end: now - 125 * 60_000, minutes: 35 }],
    queue: [], history: [], inbox: [], audit: [], faults: [],
  }]]);
  const db = {
    listDueDorms: async () => [{ id: "d1" }],
    async runTransaction(work) {
      const staged = new Map();
      await work({
        get: async path => structuredClone(docs.get(path)),
        set: (path, val) => staged.set(path, structuredClone(val)),
      });
      for (const [k, v] of staged) docs.set(k, v);
    },
  };
  await advanceDorms(db, { persistPush: true });
  const outbox = [...docs.entries()].filter(([k]) => k.startsWith("pushOutbox/")).map(([, v]) => v);
  assert.equal(outbox.filter(item => item.kind === "anomaly-alert" && item.uid === "a1").length, 1);
  assert.equal(docs.get("dorms/d1").machines[0].anomalySuspected, true);
});

test("yönetici cihazı da FCM bildirimleri için kaydolabilir", async () => {
  const { updatePush } = await import("../worker/push.mjs");
  const docs = new Map([["dorms/d1", { active: true, members: { a1: admin } }]]);
  const store = {
    runTransaction: work => work({
      get: async path => docs.get(path),
      set: (path, value) => docs.set(path, value),
    }),
  };
  const ok = await updatePush(store, { uid: "a1", token: { email_verified: true } }, {
    action: "pushRegister", dormId: "d1",
    token: "admin-mock-fcm-token-with-valid-length",
    installation: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
    near: false,
  });
  assert.equal(ok, true);
  assert.equal(docs.get("pushDevices/a1").role, "ADMIN");
  assert.equal(docs.get("pushDevices/a1").enabled, true);
});
