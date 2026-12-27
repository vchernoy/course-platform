import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { ACTIVE_RENDER_ASSET_PATH } from "../lib/active-render-assets.ts";
import { PYTHON_ASSET_PATH, PYTHON_RUNTIME_VERSION } from "../lib/site-python-assets.ts";

const require = createRequire(import.meta.url);
export async function buildPythonHighlight(publicRoot: string) {
  const cssPath = require.resolve("@vchernoy/active-runtime/highlight.css");
  const expected = JSON.parse(await readFile("package.json", "utf8")).dependencies["@vchernoy/active-runtime"];
  const installed = JSON.parse(await readFile(join(dirname(cssPath), "package.json"), "utf8")).version;
  if (expected !== PYTHON_RUNTIME_VERSION || installed !== PYTHON_RUNTIME_VERSION) throw Error("Update the generated Python asset version with the ActiveMD runtime pin");
  const outdir = join(publicRoot, PYTHON_ASSET_PATH);
  await mkdir(outdir, { recursive: true });
  await build({
    stdin: { contents: `import { pythonHighlightReply } from '@vchernoy/active-runtime/highlight/worker'; self.onmessage = ({ data }) => { const reply = pythonHighlightReply(data); if (reply) self.postMessage(reply); };`, resolveDir: process.cwd(), sourcefile: "python-highlight-worker.js" },
    outfile: join(outdir, "worker.js"), bundle: true, platform: "browser", format: "esm", target: "es2022", minify: true,
  });
  const css = await readFile(cssPath, "utf8");
  // ActivePress has a distinct host-owned scope, not a Calc-mounted .active-doc.
  // Its default style is light; skip the OS dark preference (chalkboard is explicit).
  if (!css.includes('.active-doc code[data-active-highlight="python"]')) throw Error("The shared Python palette changed; verify its host scope");
  const scoped = css.replace(/\.active-doc\b/g, ".site-python-highlight").replace(/@media \(prefers-color-scheme: dark\) \{\n[\s\S]*?\n\}\n/, "");
  await writeFile(join(outdir, "highlight.css"), scoped);
  await copyFile(require.resolve("@vchernoy/active-runtime/highlight-notices.txt"), join(outdir, "notices.txt"));
}

/** ActiveMD's render Worker for the admin editor's preview (lib/active-render-client.ts), with the licenses it asks sites to publish. */
export async function buildActiveRender(publicRoot: string) {
  const outdir = join(publicRoot, ACTIVE_RENDER_ASSET_PATH);
  await mkdir(outdir, { recursive: true });
  await build({
    stdin: { contents: `import { serveRender } from '@vchernoy/active-runtime/render/worker'; serveRender(self);`, resolveDir: process.cwd(), sourcefile: "active-render-worker.js" },
    outfile: join(outdir, "worker.js"), bundle: true, platform: "browser", format: "esm", target: "es2022", minify: true,
  });
  await copyFile(require.resolve("@vchernoy/active-runtime/render/worker-notices.txt"), join(outdir, "notices.txt"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPythonHighlight(resolve("public"));
  await buildActiveRender(resolve("public"));
}
