const dayMs = 86_400_000;
const weekMs = 7 * dayMs;
const hourMs = 3_600_000;
const modernTurkey = Date.UTC(2017, 0, 1);
const maxSummaryBytes = 16 * 1024;
const textEncoder = new TextEncoder();
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});

function local(timestamp) {
  if (timestamp >= modernTurkey) {
    const shifted = timestamp + 3 * hourMs;
    return { day: Math.floor(shifted / dayMs) * dayMs, hour: Math.floor(shifted / hourMs) % 24 };
  }
  const parts = Object.fromEntries(clock.formatToParts(timestamp).map(({ type, value }) => [type, Number(value)]));
  return { day: Date.UTC(parts.year, parts.month - 1, parts.day), hour: parts.hour };
}

const validTime = value => Number.isSafeInteger(value) && value > 0 && value <= 253402214399999;
const label = value => new Date(value).toISOString().slice(0, 10);

function mondayOf(now) {
  const day = local(now).day;
  return day - ((new Date(day).getUTCDay() + 6) % 7) * dayMs;
}

function emptyWeek() {
  return { total: 0, hours: Array(24).fill(0), days: Array(7).fill(0), missingStarts: 0, machines: [] };
}

function addToWeek(week, start, day, item, machines) {
  week.total++;
  week.days[(day - start) / dayMs]++;
  if (validTime(item.startedAt) && item.startedAt <= item.at) week.hours[local(item.startedAt).hour]++;
  else week.missingStarts++;

  let row = machines.get(item.machineId);
  if (!row) {
    row = { id: item.machineId, name: String(item.name || "Arşiv makinesi"), count: 0 };
    week.machines.push(row);
    machines.set(row.id, row);
  }
  row.count++;
}

function validRecord(item, now) {
  return validTime(item?.at) && typeof item.machineId === "string" && item.machineId &&
    Number.isInteger(item.minutes) && item.minutes >= 1 && item.minutes <= 240 && item.at <= now;
}

function buildUsageSummary(history, now) {
  const monday = mondayOf(now);
  const coverageStart = monday - 2 * weekMs;
  const summary = { version: 1, coverageStart, weeks: {}, invalidRecords: 0 };
  const seen = new Set();
  const machineIndexes = new Map();

  for (const item of Array.isArray(history) ? history : []) {
    if (item?.status && item.status !== "COMPLETED") continue;
    if (!validRecord(item, now)) {
      summary.invalidRecords++;
      continue;
    }
    const day = local(item.at).day;
    if (day < coverageStart || day >= monday + weekMs) continue;
    const key = typeof item.completionId === "string" && item.completionId
      ? JSON.stringify([item.machineId, item.completionId])
      : JSON.stringify([item.machineId, item.uid, item.at, item.minutes]);
    if (seen.has(key)) continue;
    seen.add(key);
    const start = coverageStart + Math.floor((day - coverageStart) / weekMs) * weekMs;
    if (!summary.weeks[start]) {
      summary.weeks[start] = emptyWeek();
      machineIndexes.set(start, new Map());
    }
    addToWeek(summary.weeks[start], start, day, item, machineIndexes.get(start));
  }

  return summary;
}

function coversUsage(summary, now, generation = "") {
  const required = mondayOf(now) - 2 * weekMs;
  return summary?.version === 1 && (summary.generation || "") === generation &&
    summary.coverageStart <= required && summary.weeks != null;
}

function fitsUsageSummary(summary) {
  return textEncoder.encode(JSON.stringify(summary)).byteLength <= maxSummaryBytes;
}

function updateUsageSummary(state, item, now) {
  const summary = state.usageSummary;
  if (summary?.version !== 1) return;
  const start = mondayOf(now);
  // As time moves forward, retain only the two displayed weeks and their comparison week.
  const oldest = start - 2 * weekMs;
  summary.coverageStart = Math.max(summary.coverageStart, oldest);
  for (const key of Object.keys(summary.weeks)) {
    if (Number(key) < oldest) delete summary.weeks[key];
  }
  if (!validRecord(item, now)) {
    summary.invalidRecords++;
    return;
  }
  const week = summary.weeks[start] ??= emptyWeek();
  addToWeek(week, start, local(item.at).day, item, new Map(week.machines.map(row => [row.id, row])));
  if (!fitsUsageSummary(summary)) delete state.usageSummary;
}

function usageReport(summary, currentMachines, offset, now) {
  const start = mondayOf(now) - offset * weekMs;
  const week = summary.weeks[start] ?? emptyWeek();
  const machines = new Map((Array.isArray(currentMachines) ? currentMachines : [])
    .filter(machine => typeof machine?.id === "string" && machine.id && machine.lifecycle !== "ARCHIVED")
    .map(machine => [machine.id, { id: machine.id, name: String(machine.name || "Makine"), count: 0 }]));
  for (const row of week.machines) {
    const active = machines.get(row.id);
    if (active) active.count = row.count;
    else machines.set(row.id, { ...row, archived: true });
  }
  const rows = [...machines.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "tr") || a.id.localeCompare(b.id));
  const peak = Math.max(...week.hours);
  return {
    start: label(start), end: label(start + weekMs - dayMs), total: week.total,
    comparison: summary.weeks[start - weekMs]?.total || null,
    peakHours: peak ? week.hours.flatMap((count, hour) => count === peak ? [hour] : []) : [],
    usedMachines: week.machines.length, hours: week.hours, days: week.days, machines: rows,
    missingStarts: week.missingStarts, invalidRecords: summary.invalidRecords,
  };
}

function summarizeUsage(state, offset, now) {
  return usageReport(buildUsageSummary(state.history, now), state.machines, offset, now);
}

function formatHour(hour) {
  return String(hour).padStart(2, "0") + ":00";
}

function crowdForecast(summary, history, now) {
  const hours = Array(24).fill(0);
  if (summary?.version === 1 && summary.weeks) {
    for (const week of Object.values(summary.weeks)) {
      if (!Array.isArray(week?.hours)) continue;
      for (let h = 0; h < 24; h++) hours[h] += Number(week.hours[h]) || 0;
    }
  } else if (Array.isArray(history)) {
    for (const item of history.slice(0, 500)) {
      if (item?.status && item.status !== "COMPLETED") continue;
      if (validTime(item?.startedAt) && validTime(item?.at) && item.startedAt <= item.at) {
        hours[local(item.startedAt).hour]++;
      }
    }
  }
  const sampleSize = hours.reduce((sum, count) => sum + count, 0);
  if (sampleSize < 3) {
    return { ready: false, sampleSize };
  }
  const currentHour = local(now).hour;
  let peakHour = 0;
  for (let h = 1; h < 24; h++) {
    if (hours[h] > hours[peakHour]) peakHour = h;
  }
  const peakCount = hours[peakHour];
  // Practical daytime/evening laundry window (08:00–22:00), excluding the peak hour.
  const candidates = [];
  for (let h = 8; h <= 22; h++) {
    if (h === peakHour) continue;
    candidates.push({ hour: h, count: hours[h], isToday: h > currentHour });
  }
  candidates.sort((a, b) => a.count - b.count || Number(b.isToday) - Number(a.isToday) || a.hour - b.hour);
  const best = candidates[0] || { hour: (peakHour + 4) % 24, count: 0, isToday: false };
  const peakDay = peakHour >= currentHour ? "Bugün" : "Yarın";
  const bestDay = best.isToday ? "bugün" : "yarın";
  const isNowBusy = hours[currentHour] > 0 && hours[currentHour] >= peakCount * 0.7;
  const recommendation = `${peakDay} ${formatHour(peakHour)} civarı yoğun, ${bestDay} ${formatHour(best.hour)} daha sakin.`;
  return {
    ready: true,
    sampleSize,
    currentHour,
    isNowBusy,
    peakHour,
    peakCount,
    bestHour: best.hour,
    bestCount: best.count,
    bestDay,
    recommendation,
  };
}

module.exports = { buildUsageSummary, coversUsage, crowdForecast, fitsUsageSummary, summarizeUsage, updateUsageSummary, usageReport };
