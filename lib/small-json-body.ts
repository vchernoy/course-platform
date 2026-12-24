/**
 * The JSON body of a small POST, read only up to `maxBytes`. A larger Content-Length is refused
 * before reading. The bytes are counted as they arrive too, since that header can be missing (a
 * chunked body) or name another size: reading stops at the first byte past the limit.
 *
 * `body` is null when there is none, when it isn't JSON, or when the connection broke; like any
 * other shape a browser can send, that is for the route's own checks to refuse.
 */
export async function readSmallJson(request: Request, maxBytes: number): Promise<{ tooLarge: true } | { tooLarge: false; body: unknown }> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true };
  if (!request.body) return { tooLarge: false, body: null };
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
    return { tooLarge: false, body: JSON.parse(text + decoder.decode()) as unknown };
  } catch {
    return { tooLarge: false, body: null };
  }
}
