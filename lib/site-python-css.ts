const DARK_MEDIA_BLOCK = /@media \(prefers-color-scheme: dark\) \{\n[\s\S]*?\n\}\n/;

/**
 * Scope ActiveMD's shared Python highlight palette to ActivePress's light-only host container.
 * Throws if the expected selector or dark-mode media query is missing, or if any dark-mode rule
 * remains after stripping, so upstream CSS changes fail loudly.
 */
export function scopePythonHighlightCss(css: string): string {
  if (!css.includes('.active-doc code[data-active-highlight="python"]')) throw Error("The shared Python palette changed; verify its host scope");
  if (!DARK_MEDIA_BLOCK.test(css)) throw Error("The shared Python dark-mode @media block changed; verify its removal");
  const scoped = css.replace(/\.active-doc\b/g, ".site-python-highlight").replace(DARK_MEDIA_BLOCK, "");
  if (/prefers-color-scheme\s*:\s*dark/i.test(scoped)) throw Error("Unexpected remaining dark-mode @media rule in shared Python palette");
  return scoped;
}
