export function shouldAutoloadScene({ width, cores = 8, memory = 8, saveData = false, reduced = false }) {
  return width >= 900 && cores > 4 && memory >= 4 && !saveData && !reduced;
}

export function scheduleScene(callback, browser = window) {
  let idle, timer, cancelled = false;
  const start = () => {
    if (cancelled) return;
    if (browser.requestIdleCallback) idle = browser.requestIdleCallback(callback, { timeout: 4000 });
    else timer = browser.setTimeout(callback, 1500);
  };
  if (browser.document.readyState === "complete") start();
  else browser.addEventListener("load", start, { once: true });
  return () => {
    cancelled = true;
    browser.removeEventListener("load", start);
    if (idle != null) browser.cancelIdleCallback(idle);
    if (timer != null) browser.clearTimeout(timer);
  };
}
