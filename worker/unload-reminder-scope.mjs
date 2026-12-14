const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export function unloadReminderScope(raw) {
  if (!raw) return;
  let scope;
  try { scope = JSON.parse(raw); } catch { return; }
  if (!scope || ![scope.dormId, scope.machineId, scope.studentUid, scope.adminUid].every(validId)
      || scope.studentUid === scope.adminUid) return;
  const { dormId, machineId, studentUid, adminUid } = scope;
  return {
    dormId,
    key: JSON.stringify([dormId, machineId, studentUid, adminUid]),
    forDorm: id => (machine, uid) => id === dormId && machine.id === machineId &&
      machine.uid === studentUid && (uid === studentUid || uid === adminUid),
    permitsPush: event => event.dormId === dormId && event.machineId === machineId && event.uid === studentUid,
  };
}

export function configuredUnloadReminderScope(env) {
  if (env.UNLOAD_REMINDER_MODE === "general") {
    return {
      key: "general-v1",
      forDorm: () => () => true,
      permitsPush: () => true,
      legacyWireFormat: true,
    };
  }
  return unloadReminderScope(env.UNLOAD_REMINDER_TEST_SCOPE);
}
