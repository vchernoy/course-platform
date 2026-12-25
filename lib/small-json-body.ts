/**
 * The UTF-8 text of a small POST, read only up to `maxBytes`. A larger Content-Length is refused
 * before reading. The bytes are counted as they arrive too, since that header can be missing (a
 * chunked body) or name another size: reading stops at the first byte past the limit.
 *
 * An empty body is empty text; null means the connection broke. Keep the text unchanged for signed
 * webhooks, which must verify the raw body before parsing it.
 */
export async function readSmallText(request: Request, maxBytes: number): Promise<{ tooLarge: true } | { tooLarge: false; text: string | null }> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true };
  if (!request.body) return { tooLarge: false, text: "" };
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { tooLarge: true };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { tooLarge: false, text: text + decoder.decode() };
  } catch {
    return { tooLarge: false, text: null };
  }
}

/** Read a small JSON body. Empty, invalid JSON or a broken connection gives null for the route to refuse. */
export async function readSmallJson(request: Request, maxBytes: number): Promise<{ tooLarge: true } | { tooLarge: false; body: unknown }> {
  const input = await readSmallText(request, maxBytes);
  if (input.tooLarge) return input;
  try {
    return { tooLarge: false, body: input.text === null ? null : JSON.parse(input.text) as unknown };
  } catch {
    return { tooLarge: false, body: null };
  }
}
