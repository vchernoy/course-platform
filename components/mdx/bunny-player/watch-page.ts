/** Tells when the page is shown or focused again, and when the student may be leaving it. */
export function watchPage({ onShown, onLeaving }: { onShown: () => void; onLeaving: () => void }): () => void {
  const onChange = () => {
    if (document.visibilityState === "visible") onShown();
    // The page may be closed next: phones often say no more than this.
    else onLeaving();
  };
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  window.addEventListener("pageshow", onChange);
  window.addEventListener("pagehide", onLeaving);
  return () => {
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
    window.removeEventListener("pageshow", onChange);
    window.removeEventListener("pagehide", onLeaving);
  };
}
