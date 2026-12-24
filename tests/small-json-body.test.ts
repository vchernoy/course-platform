/** The body of a small JSON POST (lib/small-json-body.ts): its bytes are counted while it is read. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readSmallJson } from "../lib/small-json-body";

/** A request whose body arrives in these pieces, without a Content-Length unless one is given; counts what is read. */
function request(pieces: (string | Uint8Array | Error)[], headers: Record<string, string> = {}) {
  const seen = { read: 0, cancelled: false };
  const rest = [...pieces];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        const next = rest.shift();
        if (next === undefined) return c.close();
        if (next instanceof Error) return c.error(next);
        seen.read++;
        c.enqueue(typeof next === "string" ? new TextEncoder().encode(next) : next);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 }
  );
  return { seen, request: new Request("https://site.test/", { method: "POST", body, headers, duplex: "half" } as RequestInit) };
}

describe("reading a small JSON body", () => {
  it("up to the limit, in bytes and not characters, also when a character is split between two pieces", async () => {
    const bytes = new TextEncoder().encode('{"a":"Ж"}'); // 10 bytes, 9 characters
    const pieces = () => [bytes.slice(0, 7), bytes.slice(7)];
    assert.deepEqual(await readSmallJson(request(pieces()).request, 10), { tooLarge: false, body: { a: "Ж" } });
    assert.deepEqual(await readSmallJson(request(pieces()).request, 9), { tooLarge: true });
  });

  it("stops at the limit when no size is named, or a smaller one", async () => {
    for (const headers of [undefined, { "content-length": "3" }, { "content-length": "many" }]) {
      const { request: r, seen } = request(Array<string>(100).fill("12345"), headers);
      assert.deepEqual(await readSmallJson(r, 12), { tooLarge: true });
      assert.deepEqual(seen, { read: 3, cancelled: true });
    }
  });

  it("reads nothing when the size it names is over the limit", async () => {
    const { request: r, seen } = request(["{}"], { "content-length": "13" });
    assert.deepEqual(await readSmallJson(r, 12), { tooLarge: true });
    assert.equal(seen.read, 0);
  });

  it("no body, no JSON or a connection that broke: null, for the route to refuse", async () => {
    assert.deepEqual(await readSmallJson(new Request("https://site.test/", { method: "POST" }), 12), { tooLarge: false, body: null });
    for (const pieces of [[], ["{not json"], ['{"a":1}', new Error("reset")]]) assert.deepEqual(await readSmallJson(request(pieces).request, 12), { tooLarge: false, body: null });
  });
});
