/** Refresh immediately on return without waking a hidden tab every minute. */
export function watchVisibleMinute(update: () => void, pause?: () => void) {
  let timer: number | undefined;
  function sync() {
    window.clearInterval(timer);
    if (document.hidden) {
      pause?.();
      return;
    }
    update();
    timer = window.setInterval(update, 60_000);
  }
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", sync);
    pause?.();
  };
}
