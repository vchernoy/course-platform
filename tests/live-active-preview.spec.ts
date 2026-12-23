import { build, type Metafile } from "esbuild";
import { describe, expect, it } from "vitest";
import { previewDelay } from "../components/admin/LiveActivePreview";
import { clearActiveRenderCache, renderActiveSource } from "../lib/active-render";
import { renderPlainActive } from "../lib/active-render-core";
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

describe("the calculator preview as you type", () => {
  // tests/browser/live-preview.pw.ts compares the two again with the preview's half in real browsers.
  it("draws what the page draws, with the same limits and messages", () => {
    clearActiveRenderCache();
    const results = Object.entries(ACTIVE_SAMPLES).map(([name, source]) => {
      const page = renderActiveSource(source);
      expect(renderPlainActive(source), name).toEqual(page);
      return [name, page.ok];
    });
    expect(results.filter(([, ok]) => !ok).map(([name]) => name)).toEqual(["mistake", "tooLong"]);
  });

  it("waits longer after a slow drawing, up to a limit", () => {
    const times = [0, 50, 100, 400, 60_000];
    expect(times.map((ms) => previewDelay(ms))).toEqual([300, 300, 300, 1200, 5000]);
    // The server draws after a longer pause.
    expect(times.map((ms) => previewDelay(ms, 800))).toEqual([800, 800, 800, 1200, 5000]);
  });

  it("the renderer has no Node modules and loads only when the preview asks for it", async () => {
    const editor = "components/admin/LiveActivePreview.tsx";
    const reader = "components/mdx/ActiveDocumentClient.tsx";
    // For a browser, esbuild refuses an import of a Node module.
    const { metafile } = await build({
      entryPoints: [editor, reader], bundle: true, splitting: true, write: false, metafile: true, outdir: "out",
      format: "esm", platform: "browser", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' },
    });
    const renderer = ["lib/active-render-core.ts", "node_modules/@vchernoy/remark-active/dist/plugin.js", "node_modules/rehype-sanitize/index.js"];
    expect(loaded(metafile, editor, true)).toEqual(expect.arrayContaining(renderer.slice(0, 2)));
    for (const entry of [editor, reader]) {
      const files = loaded(metafile, entry);
      expect(files).toContain(reader);
      for (const file of renderer) expect(files, entry).not.toContain(file);
    }
    // What the preview needs besides (finding the block, asking the server) is the editor's own too.
    const preview = ["components/admin/LiveActivePreview.tsx", "lib/active-block-at.ts", "lib/one-at-a-time.ts"];
    expect(loaded(metafile, editor)).toEqual(expect.arrayContaining(preview));
    for (const file of loaded(metafile, reader, true)) expect(file).not.toMatch(/\/admin|active-block-|one-at-a-time|active-render/);
  });
});
