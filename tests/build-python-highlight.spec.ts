import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { scopePythonHighlightCss } from "../lib/site-python-css";

const require = createRequire(import.meta.url);

describe("scopePythonHighlightCss", () => {
  it("scopes the installed ActiveMD highlight palette and removes its OS dark-mode block", async () => {
    const css = await readFile(require.resolve("@vchernoy/active-runtime/highlight.css"), "utf8");
    const scoped = scopePythonHighlightCss(css);
    expect(scoped).toContain('.site-python-highlight code[data-active-highlight="python"]');
    expect(scoped).not.toContain(".active-doc");
    expect(scoped).not.toContain("prefers-color-scheme: dark");
  });

  it("throws when the expected selector is missing", () => {
    const css = "@media (prefers-color-scheme: dark) {\n  .other { color: red; }\n}\n";
    expect(() => scopePythonHighlightCss(css)).toThrow(/palette changed/);
  });

  it("throws when the dark-mode media block does not match", () => {
    const css = '.active-doc code[data-active-highlight="python"] { color: black; }\n@media (prefers-color-scheme: dark){.active-doc{color:white}}\n';
    expect(() => scopePythonHighlightCss(css)).toThrow(/dark-mode @media block changed/);
  });

  it("throws when additional dark-mode media rules remain", () => {
    const css = [
      '.active-doc code[data-active-highlight="python"] { color: black; }',
      "@media (prefers-color-scheme: dark) {",
      '  .active-doc code[data-active-highlight="python"] { color: white; }',
      "}",
      "@media (prefers-color-scheme: dark) {",
      '  .active-doc code[data-active-highlight="python"] span { color: gray; }',
      "}",
      "",
    ].join("\n");
    expect(() => scopePythonHighlightCss(css)).toThrow(/remaining dark-mode @media rule/);

    const minified = [
      '.active-doc code[data-active-highlight="python"] { color: black; }',
      "@media (prefers-color-scheme: dark) {",
      '  .active-doc code[data-active-highlight="python"] { color: white; }',
      "}",
      "@media (PREFERS-COLOR-SCHEME:dark){.active-doc span{color:gray}}",
      "",
    ].join("\n");
    expect(() => scopePythonHighlightCss(minified)).toThrow(/remaining dark-mode @media rule/);
  });
});
