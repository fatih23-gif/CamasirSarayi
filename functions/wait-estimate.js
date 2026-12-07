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

module.exports = { estimateWait };
