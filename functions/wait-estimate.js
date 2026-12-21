const minute = 60_000;

function estimateWait(machines, queue, history, room, uid, now) {
  const line = queue.filter(entry => entry.room === room);
  const index = uid ? line.findIndex(entry => entry.uid === uid) : -1;
  const ahead = index < 0 ? line.length : index;
  const usable = machines.filter(machine => machine.room === room);
  const slots = usable.flatMap(machine => {
    if (machine.status === "AVAILABLE") return [{ id: machine.id, available: 0 }];
    if (machine.status === "RUNNING" && machine.end > now) {
      return [{ id: machine.id, available: (machine.end - now) / minute }];
    }
    return [];
  });
  if (!ahead && slots.some(slot => slot.available === 0)) return { kind: "available" };
  if (!slots.length) return { kind: "unknown" };
  const ids = new Set(usable.map(machine => machine.id));
  const durations = history.filter(item => ids.has(item.machineId) && Number.isInteger(item.minutes) &&
    item.minutes >= 1 && item.minutes <= 240).slice(0, 50).map(item => item.minutes).sort((a, b) => a - b);
  if (ahead && durations.length < 3) return { kind: "unknown" };
  function simulate(cycle, unloadBuffer) {
    const timeline = slots.map(slot => ({ ...slot, available: slot.available + (slot.available ? unloadBuffer : 0) }));
    for (const entry of line.slice(0, ahead)) {
      const first = Math.min(...timeline.map(slot => slot.available));
      const slot = timeline.find(slot => slot.available === first && slot.id === entry.preferred) ||
        timeline.find(slot => slot.available === first);
      slot.available += cycle + unloadBuffer;
    }
    return Math.ceil(Math.min(...timeline.map(slot => slot.available)));
  }
  return { kind: "range", min: simulate(durations[Math.floor((durations.length - 1) / 4)] || 0, 0),
    max: simulate(durations[Math.ceil((durations.length - 1) * 0.75)] || 0, 8) };
}

function estimateQueueSchedule(machines, queue, history, room, uid, now) {
  const line = queue.filter(entry => entry.room === room);
  const index = uid ? line.findIndex(entry => entry.uid === uid) : -1;
  const inQueue = index >= 0;
  const ahead = inQueue ? index : line.length;
  const position = inQueue ? index + 1 : line.length + 1;
  const usable = machines.filter(machine => machine.room === room && machine.lifecycle !== "ARCHIVED" && machine.status !== "OUT_OF_SERVICE");
  const ids = new Set(usable.map(machine => machine.id));
  const durations = (Array.isArray(history) ? history : [])
    .filter(item => ids.has(item.machineId) && Number.isInteger(item.minutes) && item.minutes >= 1 && item.minutes <= 240)
    .slice(0, 50).map(item => item.minutes).sort((a, b) => a - b);
  const activeMinutes = usable.filter(item => Number.isInteger(item.minutes) && item.minutes >= 1 && item.minutes <= 240).map(item => item.minutes);
  const fallbackCycle = activeMinutes.length ? Math.round(activeMinutes.reduce((sum, item) => sum + item, 0) / activeMinutes.length) : 45;
  const hasHistory = durations.length >= 3;
  const lowCycle = hasHistory ? durations[Math.floor((durations.length - 1) / 4)] : Math.max(15, Math.round(fallbackCycle * 0.85));
  const midCycle = hasHistory ? durations[Math.floor((durations.length - 1) / 2)] : fallbackCycle;
  const highCycle = hasHistory ? durations[Math.ceil((durations.length - 1) * 0.75)] : Math.min(240, Math.round(fallbackCycle * 1.15));

  const buildSlots = (cycle, unloadBuffer) => usable.flatMap(machine => {
    if (machine.status === "AVAILABLE") return [{ id: machine.id, available: 0 }];
    if (machine.status === "RUNNING" && machine.end > now) {
      return [{ id: machine.id, available: (machine.end - now) / minute + unloadBuffer }];
    }
    if (machine.status === "AWAITING_UNLOAD") {
      return [{ id: machine.id, available: Math.max(2, unloadBuffer || 5) }];
    }
    if (machine.status === "CLAIMED") {
      const claimLeft = machine.expires > now ? (machine.expires - now) / minute : 2;
      return [{ id: machine.id, available: claimLeft + cycle + unloadBuffer }];
    }
    return [];
  });

  const baseSlots = buildSlots(midCycle, 0);
  if (!baseSlots.length) {
    return { kind: "unknown", inQueue, position, ahead, source: hasHistory ? "history" : "default" };
  }
  const nextFreeMinutes = Math.ceil(Math.min(...baseSlots.map(slot => slot.available)));
  if (!ahead && nextFreeMinutes === 0) {
    return {
      kind: "available", inQueue, position, ahead: 0,
      nextFreeMinutes: 0, nextFreeAt: now,
      estimatedMinutes: 0, minMinutes: 0, maxMinutes: 0, expectedAt: now,
      source: hasHistory ? "history" : "default",
    };
  }
  function simulate(cycle, unloadBuffer) {
    const timeline = buildSlots(cycle, unloadBuffer);
    for (const entry of line.slice(0, ahead)) {
      const first = Math.min(...timeline.map(slot => slot.available));
      const slot = timeline.find(item => item.available === first && item.id === entry.preferred) ||
        timeline.find(item => item.available === first);
      slot.available += cycle + unloadBuffer;
    }
    return Math.max(1, Math.ceil(Math.min(...timeline.map(slot => slot.available))));
  }
  const minMinutes = simulate(lowCycle, 0);
  const maxMinutes = Math.max(minMinutes, simulate(highCycle, 8));
  const estimatedMinutes = Math.max(minMinutes, Math.min(maxMinutes, simulate(midCycle, 4)));
  return {
    kind: "estimate",
    inQueue,
    position,
    ahead,
    nextFreeMinutes,
    nextFreeAt: now + nextFreeMinutes * minute,
    estimatedMinutes,
    minMinutes,
    maxMinutes,
    expectedAt: now + estimatedMinutes * minute,
    source: hasHistory ? "history" : "default",
  };
}

module.exports = { estimateWait, estimateQueueSchedule };
