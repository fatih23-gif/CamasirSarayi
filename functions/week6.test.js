const test = require("node:test");
const assert = require("node:assert/strict");
const { estimateQueueSchedule } = require("./wait-estimate");
const { laundry } = require("./service");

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
