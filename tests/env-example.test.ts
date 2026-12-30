import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");

/** Set by next.config.ts for the app itself, not by the person who deploys it. */
const INTERNAL = new Set(["CP_SITE_MOUNTS", "CP_SITE_TRANSLATIONS"]);

test(".env.example names every variable the code reads (#447)", () => {
  const files = ["lib", "app", "components", "scripts"]
    .flatMap((dir) => (fs.readdirSync(path.join(root, dir), { recursive: true }) as string[]).map((f) => path.join(dir, f)))
    .filter((f) => /\.m?tsx?$/.test(f))
    .concat("proxy.ts", "next.config.ts");
  const read = new Set(files.flatMap((f) => [...fs.readFileSync(path.join(root, f), "utf8").matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!)));
  assert.ok(read.size > 20, "the search found the variables");
  const listed = new Set(fs.readFileSync(path.join(root, ".env.example"), "utf8").match(/[A-Z][A-Z0-9_]+/g));
  assert.deepEqual([...read].filter((name) => !listed.has(name) && !INTERNAL.has(name)), []);
});
