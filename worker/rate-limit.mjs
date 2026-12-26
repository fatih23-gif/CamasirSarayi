const READ_ONLY_ACTIONS = new Set(["status", "usageStats", "pushRegister", "pushUnregister"]);

function pruneOld(map, cutoff, maxEntries) {
  if (map.size <= maxEntries) return;
  for (const [key, entry] of map) {
    const stamp = typeof entry === "number" ? entry : entry.resetAt;
    if (stamp <= cutoff) map.delete(key);
    if (map.size <= maxEntries) return;
  }
  while (map.size > maxEntries) {
    const first = map.keys().next().value;
    if (first === undefined) break;
    map.delete(first);
  }
}

export function createRateLimiter(options = {}) {
  const now = options.now || (() => Date.now());
  const windowMs = options.windowMs ?? 60_000;
  const ipLimit = options.ipLimit ?? 60;
  const userWriteLimit = options.userWriteLimit ?? 20;
  const repeatCooldownMs = options.repeatCooldownMs ?? 2_000;
  const maxEntries = options.maxEntries ?? 2048;

  const ipCounters = new Map();
  const userCounters = new Map();
  const actionCooldowns = new Map();

  function consume(map, key, limit, current) {
    pruneOld(map, current, maxEntries);
    let entry = map.get(key);
    if (!entry || entry.resetAt <= current) {
      entry = { count: 0, resetAt: current + windowMs };
    }
    if (entry.count >= limit) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((entry.resetAt - current) / 1000)) };
    }
    entry.count += 1;
    map.set(key, entry);
    return { ok: true, retryAfter: 0 };
  }

  return {
    checkIp(ip) {
      if (!ip) return { ok: true, retryAfter: 0 };
      return consume(ipCounters, ip.toLowerCase(), ipLimit, now());
    },
    checkUserAction(uid, action) {
      if (!uid || !action || READ_ONLY_ACTIONS.has(action)) return { ok: true, retryAfter: 0 };
      const current = now();
      pruneOld(actionCooldowns, current, maxEntries);
      const repeatKey = `${uid}:${action}`;
      const blockedUntil = actionCooldowns.get(repeatKey) || 0;
      if (blockedUntil > current) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((blockedUntil - current) / 1000)) };
      }
      const userResult = consume(userCounters, uid, userWriteLimit, current);
      if (!userResult.ok) return userResult;
      actionCooldowns.set(repeatKey, current + repeatCooldownMs);
      return { ok: true, retryAfter: 0 };
    },
  };
}
