const DARK_MEDIA_BLOCK = /@media \(prefers-color-scheme: dark\) \{\n[\s\S]*?\n\}\n/;

/** Keep the runtime's OS palette, explicit theme overrides and fixed paper/board colors. */
export function scopePythonHighlightCss(css: string): string {
  if (!css.includes('.active-doc code[data-active-highlight="python"]')) throw Error("The shared Python palette changed; verify its host scope");
  if (!DARK_MEDIA_BLOCK.test(css)) throw Error("The shared Python dark-mode @media block changed; verify its scope");
  const remaining = css.replace(DARK_MEDIA_BLOCK, "");
  if (/prefers-color-scheme\s*:\s*dark/i.test(remaining)) throw Error("Unexpected remaining dark-mode @media rule in shared Python palette");
  return css.replace(/\.active-doc\b/g, ".site-python-highlight");
}
