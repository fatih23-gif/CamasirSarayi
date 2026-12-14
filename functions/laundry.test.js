const test = require("node:test");
const assert = require("node:assert/strict");
const { advance, change } = require("./laundry");

const minute = 60000;
const now = 1700000000000;

function fixture(status = "AVAILABLE") {
  const student = { role: "STUDENT", status: "ACTIVE" };
  return {
    members: { first: { ...student }, second: { ...student }, third: { ...student },
      pending: { ...student, status: "PENDING" }, admin: { role: "ADMIN", status: "ACTIVE" } },
    rooms: [{ id: "main", name: "Bodrum Kat" }, { id: "other", name: "İkinci Kat" }],
    machines: [{ id: "1", name: "Makine 1", room: "main", number: 1, status, uid: "" }],
    queue: [], history: [], faults: [], inbox: [], audit: [],
  };
}
function run(state, uid, action, args = {}, time = now) {
  advance(state, time);
  change(state, uid, action, args, time, "MUS123");
  advance(state, time);
}
function join(state, user, time = now) {
  run(state, user, "join", { room: "main" }, time);
}

test("son boş makine bir kişiye ayrılır, ikinci başvuru sırada kalır", () => {
  const state = fixture();
  join(state, "first");
  join(state, "second");
  assert.equal(state.machines[0].uid, "first");
  assert.equal(state.machines[0].expires, now + 5 * minute);
  assert.deepEqual(state.queue.map(item => item.uid), ["second"]);
  assert.throws(() => join(state, "first"), /Zaten/);
});

test("hak tam bitiş anında geçersiz ve FIFO ile sonraki öğrenciye geçer", () => {
  const state = fixture();
  join(state, "first");
  join(state, "second");
  join(state, "third");
  assert.throws(() => run(state, "first", "start", { id: "1", minutes: 30 }, now + 5 * minute));
  assert.equal(state.machines[0].uid, "second");
  assert.deepEqual(state.queue.map(item => item.uid), ["third"]);
});

test("100 dakika kaydedilir; süre sonunda ancak boşaltma onayıyla hak devredilir", () => {
  const state = fixture();
  join(state, "first");
  join(state, "second");
  run(state, "first", "start", { id: "1", minutes: 100 });
  assert.throws(() => run(state, "first", "start", { id: "1", minutes: 100 }));
  advance(state, now + 100 * minute);
  assert.equal(state.machines[0].status, "AWAITING_UNLOAD");
  assert.throws(() => run(state, "second", "unload", { id: "1" }, now + 101 * minute));
  run(state, "first", "unload", { id: "1" }, now + 101 * minute);
  assert.equal(state.machines[0].uid, "second");
  assert.equal(state.history[0].minutes, 100);
});

test("başka salonun boş makinesi bekleyen öğrenciye atanmaz", () => {
  const state = fixture("OUT_OF_SERVICE");
  state.machines.push({ id: "2", room: "other", status: "AVAILABLE" });
  join(state, "first");
  assert.equal(state.machines[1].status, "AVAILABLE");
  assert.equal(state.queue.length, 1);
});

test("bekleyen üyelik ve öğrenci tarafından yönetim işlemi reddedilir", () => {
  const state = fixture();
  assert.throws(() => join(state, "pending"), /Aktif/);
  assert.throws(() => run(state, "first", "machine", { name: "Makine 2" }), /yetkisi/);
  assert.throws(() => run(state, "first", "member", { uid: "pending", status: "ACTIVE" }));
});

test("katılım kodu sadece bekleyen öğrenci başvurusu oluşturur", () => {
  const state = fixture();
  assert.throws(() => run(state, "new", "enroll", { code: "WRONG1", name: "Yeni Öğrenci" }));
  run(state, "new", "enroll", { code: "MUS123", name: "Yeni Öğrenci", role: "ADMIN" });
  assert.equal(state.members.new.role, "STUDENT");
  assert.equal(state.members.new.status, "PENDING");
  run(state, "admin", "member", { uid: "new", status: "ACTIVE" });
  assert.equal(state.members.new.status, "ACTIVE");
});

test("aktif yıkama yanlışlıkla boş yapılamaz, uzatma kaydı korunur", () => {
  const state = fixture();
  join(state, "first");
  run(state, "first", "start", { id: "1", minutes: 30 });
  assert.throws(() => run(state, "admin", "machine", { id: "1", status: "AVAILABLE", name: "Makine 1", room: "main", number: 1 }));
  assert.throws(() => run(state, "first", "extend", { id: "1", minutes: 25 }));
  assert.throws(() => run(state, "admin", "extend", { id: "1", minutes: 45 }), /işlem hakkın yok/);
  run(state, "first", "extend", { id: "1", minutes: 45 });
  assert.throws(() => run(state, "admin", "unload", { id: "1" }, now + 45 * minute), /kapatamazsın/);
  run(state, "first", "unload", { id: "1" }, now + 45 * minute);
  assert.equal(state.history[0].updates[0].previous, 30);
});

test("yönetici sıraya, kullanım hakkına ve aktif üyeliğe müdahale edemez", () => {
  const state = fixture();
  join(state, "first");
  join(state, "second");
  assert.throws(() => run(state, "admin", "remove", { uid: "first", reason: "Eski istemci" }));
  assert.throws(() => run(state, "admin", "leave"));
  assert.throws(() => run(state, "admin", "member", { uid: "second", status: "SUSPENDED" }));
  assert.throws(() => run(state, "admin", "machine", {
    id: "1", status: "OUT_OF_SERVICE", name: "Makine 1", roomName: "Bodrum Kat", number: 1,
  }));
  assert.equal(state.machines[0].uid, "first");
  assert.deepEqual(state.queue.map(item => item.uid), ["second"]);
});

test("elle yazılan çamaşırhane oluşturulur ve aynı ad yeniden kullanılır", () => {
  const state = fixture();
  const machine = { name: "Makine", number: 2, status: "AVAILABLE" };
  run(state, "admin", "machine", { ...machine, roomName: "  Arka   Bina " });
  const room = state.rooms.find(item => item.name === "Arka Bina");
  assert.ok(room);
  assert.equal(state.machines[1].room, room.id);
  assert.throws(() => run(state, "admin", "machine", { ...machine, roomName: "ARKA BİNA" }), /zaten kullanılıyor/);
  run(state, "admin", "machine", { ...machine, number: 3, roomName: "ARKA BİNA" });
  assert.equal(state.machines[2].room, room.id);
  assert.equal(state.rooms.length, 3);
});

test("yönetici bekleyen öğrencinin salonundaki son makineyi taşıyamaz", () => {
  const state = fixture("OUT_OF_SERVICE");
  join(state, "first");
  assert.throws(() => run(state, "admin", "machine", {
    id: "1", name: "Makine 1", number: 1, status: "OUT_OF_SERVICE", roomName: "Yeni Kat",
  }), /son makinesi/);
  assert.equal(state.machines[0].room, "main");
  assert.equal(state.rooms.length, 2);
});

test("aynı öğrenci bir dakika içinde ikinci arıza bildirimi oluşturamaz", () => {
  const state = fixture();
  const report = { id: "1", description: "Makine çalışmıyor." };
  run(state, "first", "report", report);
  assert.throws(() => run(state, "first", "report", report, now + 59000), /1 dakika/);
  run(state, "first", "report", report, now + minute);
  assert.equal(state.faults.length, 2);
});

test("boş makine detayından istenen makine ayrılabilir", () => {
  const state = fixture();
  state.machines.push({ id: "2", number: 2, room: "main", status: "AVAILABLE", name: "Makine 2" });
  run(state, "first", "join", { id: "2" });
  assert.equal(state.machines[0].status, "AVAILABLE");
  assert.equal(state.machines[1].uid, "first");
  assert.ok(state.machines[1].claimId);
  advance(state, now + 4 * minute);
  advance(state, now + 4 * minute + 1000);
  assert.equal(state.inbox.filter(item => item.title === "Sıra hakkın bitmek üzere").length, 1);
});


test("gecersiz yikama sureleri reddedilir", () => {
  const state = fixture();
  join(state, "first");

  for (const minutes of [0, -1, 241, 1.5, "30"]) {
    assert.throws(() =>
      run(state, "first", "start", { id: "1", minutes })
    );
  }

  assert.equal(state.machines[0].status, "CLAIMED");
  assert.equal(state.machines[0].uid, "first");
});

test("minimum ve maksimum yikama sureleri kabul edilir", () => {
  for (const minutes of [1, 240]) {
    const state = fixture();
    join(state, "first");
    run(state, "first", "start", { id: "1", minutes });

    assert.equal(state.machines[0].status, "RUNNING");
    assert.equal(state.machines[0].minutes, minutes);
    assert.equal(state.machines[0].end, now + minutes * minute);
  }
});

test("kullanim hakkindan vazgecilince sira devredilir", () => {
  const state = fixture();
  join(state, "first");
  join(state, "second");

  run(state, "first", "leave");

  assert.equal(state.machines[0].uid, "second");
  assert.equal(state.machines[0].status, "CLAIMED");
  assert.equal(state.queue.length, 0);
});

test("ogrenci baska ogrencinin bildirimini degistiremez", () => {
  const state = fixture();
  join(state, "first");

  const item = state.inbox.find(n => n.uid === "first");
  assert.ok(item);

  run(state, "second", "read", { id: item.id });
  assert.equal(item.read, false);

  run(state, "first", "read", { id: item.id });
  assert.equal(item.read, true);
});

function machineOperation(state, operation, extra = {}, actor = "admin") {
  const machine = state.machines[0];
  run(state, actor, "machineOperation", {
    id: machine.id, operation, expectedStatus: machine.status,
    expectedLifecycle: machine.lifecycle || "", ...extra,
  });
}

test("yurt genelinde numara çakışmaz ve eski düzenleme isteği çalışır", () => {
  const state = fixture();
  const edit = { id: "1", name: "Yeni Ad", number: 1, status: "AVAILABLE", room: "main" };
  run(state, "admin", "machine", edit);
  assert.equal(state.machines[0].name, "Yeni Ad");
  assert.throws(() => run(state, "admin", "machine", { ...edit, id: "", room: "other" }), /bu yurtta/);
});

test("bakım, pasif, açma ve arşiv işlemleri kullanım geçmişini korur", () => {
  const state = fixture();
  state.history.push({ machineId: "1", minutes: 30 });
  for (const [operation, expected] of [
    ["maintenance", "MAINTENANCE"], ["activate", undefined],
    ["deactivate", "INACTIVE"], ["activate", undefined], ["archive", "ARCHIVED"],
  ]) {
    machineOperation(state, operation);
    assert.equal(state.machines[0].lifecycle, expected);
    assert.equal(state.machines[0].status, expected ? "OUT_OF_SERVICE" : "AVAILABLE");
  }
  assert.deepEqual(state.history, [{ machineId: "1", minutes: 30 }]);
  assert.throws(() => machineOperation(state, "activate"), /bulunamadı/);
});

test("çalışan, hak ayrılmış ve boşaltma bekleyen makineler kapatılamaz", () => {
  for (const status of ["RUNNING", "CLAIMED", "AWAITING_UNLOAD"]) {
    const state = fixture(status);
    Object.assign(state.machines[0], { end: now + minute, expires: now + minute, uid: "first" });
    for (const operation of ["archive", "maintenance", "deactivate"]) {
      assert.throws(() => machineOperation(state, operation), /Aktif kullanım/);
    }
  }
});

test("bekleyen salonun son uygun makinesi kapatılamaz ve öğrenci yönetemez", () => {
  const state = fixture("OUT_OF_SERVICE");
  state.queue.push({ uid: "first", room: "main" });
  assert.throws(() => machineOperation(state, "archive"), /son kullanılabilir/);
  assert.throws(() => machineOperation(state, "archive", {}, "second"), /Yönetici yetkisi/);
  assert.throws(() => machineOperation(state, "archive", { id: "other-dorm-machine" }), /bulunamadı/);
});

test("iki onay sıralamasında aynı yıkama yalnız bir kez kapanır, FIFO ve bildirim korunur", () => {
  for (const adminFirst of [true, false]) {
    const state = fixture("AWAITING_UNLOAD");
    const machine = state.machines[0];
    Object.assign(machine, { uid: "first", claimId: "wash-1", start: now - minute, minutes: 1 });
    state.queue.push({ uid: "second", room: "main" }, { uid: "third", room: "main" });
    const admin = () => machineOperation(state, "unload", { start: now - minute, claimId: "wash-1" });
    const student = () => run(state, "first", "unload", { id: "1" });
    (adminFirst ? admin : student)();
    assert.throws(adminFirst ? student : admin);
    assert.equal(state.history.length, 1);
    assert.equal(machine.uid, "second");
    assert.equal(machine.status, "CLAIMED");
    assert.equal(machine.expires, now + 5 * minute);
    assert.deepEqual(state.queue.map(item => item.uid), ["third"]);
    assert.deepEqual(state.inbox.map(({ uid, kind }) => [uid, kind]), [["second", "claim"], ["first", "unloaded"]]);
    assert.equal(state.audit.length, adminFirst ? 1 : 0);
  }
});

test("eski yıkama onayı yeni yıkamaya uygulanmaz, sıra yoksa makine boşalır", () => {
  const state = fixture("AWAITING_UNLOAD");
  const machine = state.machines[0];
  Object.assign(machine, { uid: "first", claimId: "wash-2", start: now - minute, minutes: 1 });
  assert.throws(() => machineOperation(state, "unload", { start: now - minute, claimId: "wash-1" }), /değişti/);
  machineOperation(state, "unload", { start: now - minute, claimId: "wash-2" });
  assert.equal(machine.status, "AVAILABLE");
  assert.equal(machine.uid, "");
});

test("yerel transaction kuyruğunda eşzamanlı öğrenci ve yönetici onayı bir kez işlenir", async () => {
  const { laundry } = require("./service");
  const { buildUsageSummary } = require("./usage-statistics");
  const state = fixture("AWAITING_UNLOAD");
  state.active = true;
  const current = Date.now();
  state.usageSummary = buildUsageSummary([], current);
  Object.assign(state.machines[0], { uid: "first", claimId: "wash", start: now, minutes: 1 });
  state.queue.push({ uid: "second", room: "main" });
  const docs = new Map([["dorms/test", state], ["dorms/foreign", { ...fixture(), active: true, members: {} }]]);
  let lock = Promise.resolve();
  const db = { runTransaction(work) {
    const operation = lock.then(async () => {
      const updates = new Map();
      const result = await work({
        get: async path => structuredClone(docs.get(path)),
        set: (path, value) => updates.set(path, value),
      });
      for (const [path, value] of updates) docs.set(path, value);
      return result;
    });
    lock = operation.catch(() => {});
    return operation;
  } };
  const sent = [];
  const act = (uid, action, args, dormId = "test") => laundry(db, {
    auth: { uid, token: { email_verified: true } },
    data: { dormId, action, id: "1", ...args },
    onPush: (_, events) => sent.push(...events.map(({ uid, kind }) => [uid, kind])),
  });
  await assert.rejects(act("admin", "machineOperation", { operation: "archive" }, "foreign"), { code: "permission-denied" });
  const results = await Promise.allSettled([
    act("admin", "machineOperation", { operation: "unload", start: now, claimId: "wash" }),
    act("first", "unload", {}),
  ]);
  assert.deepEqual(results.map(item => item.status), ["fulfilled", "rejected"]);
  assert.equal(docs.get("dorms/test").history.length, 1);
  assert.equal(Object.values(docs.get("dorms/test").usageSummary.weeks).reduce((sum, week) => sum + week.total, 0), 1);
  assert.equal(docs.get("dorms/test").machines[0].uid, "second");
  assert.equal(docs.get("dorms/foreign").history.length, 0);
  assert.deepEqual(sent.sort(), [["first", "unloaded"], ["second", "claim"]]);
});

test("pilot dışındaki boşaltma geçmişi yazar ve mevcut istatistik özetini değiştirmez", async () => {
  const { laundry } = require("./service");
  const { buildUsageSummary } = require("./usage-statistics");
  const state = fixture("AWAITING_UNLOAD");
  state.active = true;
  const current = Date.now();
  Object.assign(state.machines[0], { uid: "first", claimId: "wash", start: current, minutes: 1 });
  state.usageSummary = { ...buildUsageSummary([], current), generation: "pilot-generation" };
  let stored;
  await laundry({ runTransaction: work => work({
    get: async () => state,
    set: (_, data) => { stored = data; },
  }) }, {
    auth: { uid: "first", token: { email_verified: true } },
    data: { dormId: "outside", action: "unload", id: "1" },
    usagePilot: { dormId: "pilot", generation: "pilot-generation" },
  });
  assert.equal(stored.history.length, 1);
  assert.deepEqual(stored.usageSummary.weeks, {});
});
