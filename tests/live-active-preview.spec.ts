import { build, type Metafile } from "esbuild";
import { serveRender } from "@vchernoy/active-runtime/render/worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewDelay } from "../components/admin/LiveActivePreview";
import { clearActiveRenderCache, renderActiveSource } from "../lib/active-render";
import { ACTIVE_RENDER_TIMEOUT, createActiveRenderer } from "../lib/active-render-client";
import { ACTIVE_SAMPLES } from "./active-samples";

/** Every source file a browser fetches with an entry; with `later`, also what its dynamic imports bring. */
function loaded(meta: Metafile, entry: string, later = false): string[] {
  const seen = new Set<string>();
  const queue = Object.keys(meta.outputs).filter((o) => meta.outputs[o]!.entryPoint === entry);
  expect(queue).toHaveLength(1);
  for (const out of queue) {
    if (seen.has(out)) continue;
    seen.add(out);
    for (const i of meta.outputs[out]!.imports) if (!i.external && (later || i.kind !== "dynamic-import")) queue.push(i.path);
  }
  return [...seen].flatMap((o) => Object.entries(meta.outputs[o]!.inputs).filter(([, v]) => v.bytesInOutput > 0).map(([k]) => k));
}

/** The published Worker code behind the Worker interface; with `hang` it never answers, as for a very slow document. */
let hang = false;
class InlineWorker {
  onmessage?: (event: { data: unknown }) => void;
  scope = {
    onmessage: null as null | ((event: { data: unknown }) => void),
    postMessage: (data: unknown) => queueMicrotask(() => this.onmessage?.({ data })),
  };
  constructor() { serveRender(this.scope); }
  postMessage(data: unknown) { if (!hang) this.scope.onmessage!({ data }); }
  terminate() {}
}
beforeEach(() => { hang = false; vi.stubGlobal("Worker", InlineWorker); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the calculator preview as you type", () => {
  // tests/browser/live-preview.pw.ts compares the two again with the preview's half in real browsers.
  it("draws what the page draws, with the same limits and messages", async () => {
    clearActiveRenderCache();
    const renderer = createActiveRenderer();
    const results: [string, boolean][] = [];
    for (const [name, source] of Object.entries(ACTIVE_SAMPLES)) {
      const page = renderActiveSource(source);
      expect(await renderer.render(source), name).toEqual(page);
      results.push([name, page.ok]);
    }
    expect(results.filter(([, ok]) => !ok).map(([name]) => name)).toEqual(["mistake", "tooLong"]);
  });

  it("gives up on a calculator that takes too long, and draws the next one", async () => {
    vi.useFakeTimers();
    hang = true;
    const renderer = createActiveRenderer();
    const slow = renderer.render("slow");
    await vi.advanceTimersByTimeAsync(3500);
    expect(await slow).toEqual({ ok: false, error: ACTIVE_RENDER_TIMEOUT, messages: [] });
    const older = renderer.render("older");
    hang = false;
    expect(await renderer.render("next")).toMatchObject({ ok: true });
    expect(await older).toBeNull();
  });

  it("waits longer after a slow drawing, up to a limit", () => {
    const times = [0, 50, 100, 400, 60_000];
    expect(times.map((ms) => previewDelay(ms))).toEqual([300, 300, 300, 1200, 5000]);
    // The server draws after a longer pause.
    expect(times.map((ms) => previewDelay(ms, 800))).toEqual([800, 800, 800, 1200, 5000]);
  });

  it("no page carries the renderer, not even the editor", async () => {
    const editor = "components/admin/LiveActivePreview.tsx";
    const reader = "components/mdx/ActiveDocumentClient.tsx";
    // For a browser, esbuild refuses an import of a Node module.
    const { metafile } = await build({
      entryPoints: [editor, reader], bundle: true, splitting: true, write: false, metafile: true, outdir: "out",
      format: "esm", platform: "browser", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' },
    });
    const renderer = ["lib/active-render-core.ts", "node_modules/@vchernoy/remark-active/dist/plugin.js", "node_modules/rehype-sanitize/index.js"];
    for (const entry of [editor, reader]) {
      const files = loaded(metafile, entry, true);
      expect(files).toContain(reader);
      for (const file of renderer) expect(files, entry).not.toContain(file);
    }
    // What the preview needs besides (finding the block, asking the server) is the editor's own too.
    const preview = ["components/admin/LiveActivePreview.tsx", "lib/active-block-at.ts", "lib/active-render-client.ts", "lib/one-at-a-time.ts"];
    expect(loaded(metafile, editor)).toEqual(expect.arrayContaining(preview));
    for (const file of loaded(metafile, reader, true)) expect(file).not.toMatch(/\/admin|active-block-|one-at-a-time|active-render/);
  });
});
