export const workerRequestLimit = 40;

export function requestBudget(fetcher, limit = workerRequestLimit) {
  let used = 0;
  return {
    get remaining() { return limit - used; },
    async fetch(url, options) {
      if (used >= limit) throw new Error("WORKER_SUBREQUEST_BUDGET");
      used++;
      return fetcher(url, { ...options, redirect: "manual" });
    },
  };
}
