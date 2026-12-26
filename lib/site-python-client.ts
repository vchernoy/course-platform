import { PYTHON_ASSET_PATH } from "./site-python-assets";

const MARKER = 'pre > code[data-active-highlight="python"]';

/** One optional task per complete host-owned page or preview revision, not per code fence. */
export function enhanceSitePython(root: HTMLElement): () => void {
  if (!root.querySelector(MARKER) || document.visibilityState === "hidden") return () => {};
  const task = new AbortController();
  const cancel = () => task.abort();
  const onHidden = () => { if (document.visibilityState === "hidden") cancel(); };
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", cancel);
  // This class affects only the separate optional palette, not ActiveMD mount discovery.
  root.classList.add("site-python-highlight");
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = `${PYTHON_ASSET_PATH}/highlight.css`;
  document.head.append(stylesheet);
  void import("@vchernoy/active-runtime/highlight").then(({ highlightCode }) => {
    if (!task.signal.aborted && root.isConnected) return highlightCode(root, {
      signal: task.signal,
      mode: "viewport",
      createWorker: () => new Worker(`${PYTHON_ASSET_PATH}/worker.js`, { type: "module" }),
    });
  }).catch(() => { /* Missing assets, browser support or policy: the literal text stays readable. */ });
  return () => {
    cancel();
    stylesheet.remove();
    root.classList.remove("site-python-highlight");
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", cancel);
  };
}
