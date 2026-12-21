// A restored page might have missed every timer while it was in the back/forward cache.
export function watchVisiblePage(check: (signal: AbortSignal) => Promise<void>, interval: number, immediate = false) {
  const controller = new AbortController();
  let checking = false;
  async function run() {
    if (checking || document.hidden || controller.signal.aborted) return;
    checking = true;
    try { await check(controller.signal); }
    finally { checking = false; }
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted) void run();
  }
  if (immediate) void run();
  const timer = setInterval(run, interval);
  const options = { signal: controller.signal };
  window.addEventListener("focus", run, options);
  window.addEventListener("pageshow", restore, options);
  document.addEventListener("visibilitychange", run, options);
  return () => {
    clearInterval(timer);
    controller.abort();
  };
}
