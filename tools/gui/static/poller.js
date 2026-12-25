export const JOB_STATUS_BADGES = {
  idle: ["Idle", "status"],
  planning: ["Inspecting", "status loading"],
  plan_ready: ["Plan ready", "status ready"],
  running: ["Running", "status loading"],
  succeeded: ["Complete", "status ready"],
  failed: ["Failed", "status failed"],
  cancelled: ["Cancelled", "status"],
  restarting: ["Restarting", "status loading"],
};

export function createPoller(fn, intervalMs) {
  let timer = null;
  let generation = 0;
  let stopped = true;

  async function run(gen) {
    if (stopped || gen !== generation) return;
    const isCurrent = () => !stopped && gen === generation;
    const keepPolling = await fn(isCurrent);
    if (keepPolling && isCurrent()) {
      queue(intervalMs, gen);
    }
  }

  function queue(delayMs, gen) {
    clearTimeout(timer);
    timer = null;
    if (stopped || gen !== generation) return;
    timer = setTimeout(() => {
      timer = null;
      run(gen);
    }, delayMs);
  }

  return {
    startNow() {
      clearTimeout(timer);
      timer = null;
      stopped = false;
      const gen = ++generation;
      return run(gen);
    },
    schedule(delayMs = intervalMs) {
      clearTimeout(timer);
      timer = null;
      stopped = false;
      const gen = ++generation;
      queue(delayMs, gen);
    },
    stop() {
      stopped = true;
      generation += 1;
      clearTimeout(timer);
      timer = null;
    },
    isActive() {
      return !stopped;
    },
  };
}
