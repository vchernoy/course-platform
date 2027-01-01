/** As `hashPublishedMdxSource` (lib/drafts/source-hash.ts), in the browser. Undefined where it can't, on plain http. */
export async function sourceHashInBrowser(source: string): Promise<string | undefined> {
  const digest = await globalThis.crypto?.subtle?.digest("SHA-256", new TextEncoder().encode(source));
  return digest && Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
