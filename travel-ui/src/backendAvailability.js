const abortError = () => new DOMException("Cancelled", "AbortError");

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function createBackendGate({ baseUrl = "", fetcher = (...args) => fetch(...args),
  budgetMs = 70000, attemptMs = 7000, pauseMs = 1000, reuseMs = 120000, onState = () => {} } = {}) {
  let readyUntil = 0, flight;
  async function probe(signal) {
    const publish = next => { if (flight?.controller.signal === signal) onState(next); };
    publish("checking");
    const end = Date.now() + budgetMs;
    while (!signal.aborted && Date.now() < end) {
      const request = new AbortController();
      const abort = () => request.abort();
      signal.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, Math.min(attemptMs, end - Date.now()));
      try {
        const response = await fetcher(`${baseUrl}/health`, { signal: request.signal, cache: "no-store" });
        const data = await response.json();
        if (signal.aborted) throw abortError();
        if (response.ok && data.ok === true) {
          readyUntil = Date.now() + reuseMs;
          publish("ready");
          return;
        }
      } catch { /* Only the read-only health probe is retried. */ }
      finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
      if (!signal.aborted && Date.now() < end) await pause(Math.min(pauseMs, end - Date.now()), signal);
    }
    if (signal.aborted) throw abortError();
    publish("unavailable");
    throw new Error("Máy chủ chưa sẵn sàng. Vui lòng thử lại sau ít phút.");
  }

  async function wait(signal) {
    if (signal?.aborted) throw abortError();
    if (Date.now() < readyUntil) return;
    if (flight?.controller.signal.aborted) flight = null;
    if (!flight) {
      const task = { controller: new AbortController(), users: 0, done: false };
      flight = task;
      task.promise = probe(task.controller.signal).finally(() => {
        task.done = true;
        if (flight === task) {
          if (task.controller.signal.aborted) onState("idle");
          flight = null;
        }
      });
    }
    const task = flight;
    task.users++;
    try {
      await new Promise((resolve, reject) => {
        const abort = () => { signal?.removeEventListener("abort", abort); reject(abortError()); };
        signal?.addEventListener("abort", abort, { once: true });
        task.promise.then(
          result => { signal?.removeEventListener("abort", abort); resolve(result); },
          error => { signal?.removeEventListener("abort", abort); reject(error); });
      });
    } finally {
      task.users--;
      if (!task.users && !task.done) task.controller.abort();
    }
  }
  return { wait, retry() { readyUntil = 0; return wait(); }, invalidate() { readyUntil = 0; } };
}

let state = "idle";
const listeners = new Set();
export const subscribeBackend = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const getBackendState = () => state;
export const backendGate = createBackendGate({
  baseUrl: (import.meta.env?.VITE_API_BASE_URL || "").replace(/\/+$/, ""),
  onState(next) { state = next; listeners.forEach(listener => listener()); },
});
