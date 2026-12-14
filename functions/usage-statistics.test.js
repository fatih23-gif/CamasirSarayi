const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeUsage } = require("./usage-statistics");
const { laundry } = require("./service");
const at = value => Date.parse(value);
const now = at("2026-12-13T20:59:59Z");
const wash = (id, date, extra = {}) => ({ machineId: id, at: at(date), minutes: 30, ...extra });

test("Türkiye saatinde pazartesi sınırı ve önceki hafta ayrılır", () => {
  const state = { history: [
    wash("a", "2026-12-06T20:59:59Z"),
    wash("a", "2026-12-06T21:00:00Z"),
    wash("a", "2026-12-13T20:59:59Z"),
    wash("a", "2026-12-13T21:00:00Z"),
  ] };
  const current = summarizeUsage(state, 0, now);
  assert.deepEqual([current.start, current.end, current.total, current.comparison],
    ["2026-12-07", "2026-12-13", 2, 1]);
  assert.deepEqual(current.days, [1, 0, 0, 0, 0, 0, 1]);
  assert.equal(summarizeUsage(state, 1, now).total, 1);
  assert.equal(summarizeUsage(state, 0, now + 1000).total, 1);
});

test("tamamlanma ve başlangıç farklı günlerde olabilir; eksik başlangıç uydurulmaz", () => {
  const report = summarizeUsage({ history: [
    wash("a", "2026-12-06T21:10Z", { startedAt: at("2026-12-06T20:40Z") }),
    wash("a", "2026-12-06T21:20Z"),
  ] }, 0, now);
  assert.equal(report.total, 2);
  assert.equal(report.hours[23], 1);
  assert.deepEqual(report.peakHours, [23]);
  assert.equal(report.missingStarts, 1);
  assert.equal(report.days[0], 2);
});

test("kimliğe göre gruplama, arşiv, sıfır kullanım ve yinelenen kaydın ayıklanması", () => {
  const item = wash("a", "2026-12-07T08:00Z", { completionId: "x", uid: "test-user", name: "Eski Ad" });
  const report = summarizeUsage({ machines: [
    { id: "a", name: "Yeni Ad" }, { id: "zero", name: "Kullanılmadı" },
  ], history: [item, { ...item }, wash("old", "2026-12-07T10:00Z", { name: "Eski Makine" })] }, 0, now);
  assert.equal(report.total, 2);
  assert.equal(report.usedMachines, 2);
  assert.equal(report.machines.find(item => item.id === "a").name, "Yeni Ad");
  assert.equal(report.machines.find(item => item.id === "old").archived, true);
  assert.equal(report.machines.find(item => item.id === "zero").count, 0);
  assert.ok(!JSON.stringify(report).includes("test-user"));
});

test("iptal, devam eden ve bozuk veriler toplamı artırmaz; uzun liste korunur", () => {
  const machines = Array.from({ length: 150 }, (_, i) => ({ id: String(i), name: "Makine " + i }));
  const report = summarizeUsage({ machines, history: [
    wash("0", "2026-12-07T10:00Z", { status: "CANCELLED" }),
    wash("0", "2026-12-07T10:00Z", { status: "RUNNING" }),
    { at: "invalid" }, null,
  ] }, 0, now);
  assert.equal(report.total, 0);
  assert.equal(report.invalidRecords, 2);
  assert.equal(report.machines.length, 150);
  assert.equal(report.comparison, null);
  assert.deepEqual(summarizeUsage({}, 0, now).machines, []);
});

test("istatistik isteği yetkili yurt yöneticisine özel; yalnız ilk ziyaret özeti hazırlar", async () => {
  const active = { role: "ADMIN", status: "ACTIVE" };
  const docs = {
    "dorms/test": { active: true, members: { admin: active, student: { role: "STUDENT", status: "ACTIVE" },
      staff: { ...active, staffScope: "OPERATIONS" }, inactive: { ...active, status: "SUSPENDED" } } },
    "dorms/foreign": { active: true, members: { other: active } },
  };
  const historyReads = [];
  let writes = 0;
  const db = { runTransaction: work => work({
    get: async (path, fields) => {
      if (fields.includes("history")) {
        assert.deepEqual(fields, ["history"]);
        historyReads.push(path);
      }
      assert.ok(!fields.includes("inbox"));
      return structuredClone(docs[path]);
    },
    set: () => assert.fail("İstatistik işlemi yurt belgesini değiştirmemeli."),
    patch: (path, data) => {
      assert.deepEqual(Object.keys(data), ["usageSummary"]);
      Object.assign(docs[path], data);
      writes++;
    },
  }) };
  const request = (uid, dormId, week = 0) => laundry(db, {
    auth: { uid, token: { email_verified: true } }, data: { action: "usageStats", dormId, week },
  });
  assert.equal((await request("admin", "test")).total, 0);
  assert.equal((await request("admin", "test", 1)).total, 0);
  await assert.rejects(request("student", "test"), { code: "permission-denied" });
  await assert.rejects(request("staff", "test"), { code: "permission-denied" });
  await assert.rejects(request("inactive", "test"), { code: "permission-denied" });
  await assert.rejects(request("admin", "foreign"), { code: "permission-denied" });
  await assert.rejects(request("admin", "test", 3), { code: "invalid-argument" });
  assert.deepEqual(historyReads, ["dorms/test"]);
  assert.equal(writes, 1);
});

test("yönetici ve öğrenci aynı yıkamayı iki kez tamamlayamaz, başlangıç korunur", () => {
  const { buildUsageSummary, usageReport } = require("./usage-statistics");
  const { change } = require("./laundry");
  const state = { members: { admin: { role: "ADMIN", status: "ACTIVE" }, student: { role: "STUDENT", status: "ACTIVE" } },
    machines: [{ id: "a", status: "AWAITING_UNLOAD", uid: "student", start: now - 1800000, minutes: 30, claimId: "once" }],
    inbox: [], audit: [], history: [], usageSummary: buildUsageSummary([], now) };
  change(state, "admin", "machineOperation", { id: "a", operation: "unload", start: now - 1800000, claimId: "once" }, now);
  assert.throws(() => change(state, "student", "unload", { id: "a" }, now));
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].startedAt, now - 1800000);
  assert.equal(summarizeUsage(state, 0, now).total, 1);
  assert.deepEqual(usageReport(state.usageSummary, state.machines, 0, now), summarizeUsage(state, 0, now));
});

test("hafta devri, eski kayıtlar ve canlı tamamlanma aynı toplamı verir", () => {
  const { buildUsageSummary, updateUsageSummary, usageReport, coversUsage } = require("./usage-statistics");
  const history = [wash("a", "2026-12-07T10:00Z"), wash("b", "2026-11-29T10:00Z")];
  const state = { usageSummary: buildUsageSummary(history, now) };
  const next = at("2026-12-14T09:00Z");
  const item = wash("a", "2026-12-14T09:00Z", { startedAt: at("2026-12-14T08:30Z"), completionId: "new" });
  updateUsageSummary(state, item, next);
  history.unshift(item);
  assert.ok(coversUsage(state.usageSummary, next));
  for (const week of [0, 1]) {
    assert.deepEqual(usageReport(state.usageSummary, [], week, next), summarizeUsage({ history }, week, next));
  }
});

test("pilot dışında okuma yapılmaz, geri dönüş sonrası yeni nesil eski özeti yeniden hazırlar", async () => {
  const { buildUsageSummary } = require("./usage-statistics");
  const current = Date.now();
  const history = [{ machineId: "a", at: current, minutes: 1, completionId: "rolled-back-wash" }];
  const state = { active: true, machines: [], members: { admin: { role: "ADMIN", status: "ACTIVE" } },
    usageSummary: { ...buildUsageSummary([], current), generation: "previous" } };
  let reads = 0;
  let limited = false;
  const db = { runTransaction: work => work({
    get: async (_, fields) => {
      reads++;
      if (!fields.includes("history")) return state;
      if (limited) throw Object.assign(new Error("limit"), { diagnostic: "USAGE_PREP_LIMIT" });
      return { history };
    },
    patch: (_, data) => Object.assign(state, data),
  }) };
  const request = (dormId, generation) => laundry(db, {
    auth: { uid: "admin", token: { email_verified: true } },
    data: { dormId, action: "usageStats", week: 0 }, usagePilot: { dormId: "test", generation },
  });
  await assert.rejects(request("other", "next"), { code: "unavailable" });
  await assert.rejects(request("test", ""), { code: "unavailable" });
  assert.equal(reads, 0);
  limited = true;
  await assert.rejects(request("test", "next"), { code: "unavailable" });
  assert.equal(state.usageSummary.generation, "previous");
  limited = false;
  assert.equal((await request("test", "next")).total, 1);
  assert.equal(state.usageSummary.generation, "next");
});
