import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  config: { token: "test-token", webhookSecret: "test-secret" } as { token: string; webhookSecret: string } | null,
  handleUpdate: vi.fn(),
  botDeps: vi.fn(),
}));
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<object>()),
  telegramConfig: () => state.config,
}));
vi.mock("@/lib/telegram-bot", () => ({ handleUpdate: state.handleUpdate }));
vi.mock("@/lib/telegram-deps", () => ({ botDeps: state.botDeps }));
import { POST } from "@/app/api/telegram/webhook/route";

const MAX = 256 * 1024;
const secret = { "x-telegram-bot-api-secret-token": "test-secret" };

function request(chunks: readonly Uint8Array[], headers: Record<string, string> = secret) {
  const seen = { read: 0, cancelled: false };
  const pieces = [...chunks];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const part = pieces.shift();
        if (!part) return controller.close();
        seen.read++;
        controller.enqueue(part);
      },
      cancel() { seen.cancelled = true; },
    },
    { highWaterMark: 0 },
  );
  return {
    seen,
    request: new Request("https://site.test/api/telegram/webhook", { method: "POST", body, headers, duplex: "half" } as RequestInit),
  };
}

describe("Telegram webhook request body limit", () => {
  beforeEach(() => {
    state.config = { token: "test-token", webhookSecret: "test-secret" };
    state.handleUpdate.mockReset();
    state.botDeps.mockReset().mockResolvedValue({ test: true });
  });

  it("authenticates before reading any body", async () => {
    const input = request([new Uint8Array(MAX + 1)], {});
    expect((await POST(input.request)).status).toBe(401);
    expect(input.seen.read).toBe(0);
    state.config = null;
    const disabled = request([new Uint8Array(MAX + 1)]);
    expect((await POST(disabled.request)).status).toBe(404);
    expect(disabled.seen.read).toBe(0);
    expect(state.botDeps).not.toHaveBeenCalled();
  });

  it("refuses a declared oversized request without reading it", async () => {
    const input = request([new Uint8Array(1)], { ...secret, "content-length": String(MAX + 1) });
    expect((await POST(input.request)).status).toBe(413);
    expect(input.seen.read).toBe(0);
    expect(state.botDeps).not.toHaveBeenCalled();
  });

  it("bounds the actual bytes even without an honest Content-Length, and cancels the stream", async () => {
    for (const headers of [secret, { ...secret, "content-length": "1" }]) {
      const input = request([new Uint8Array(MAX), new Uint8Array(1), new Uint8Array(10)], headers);
      expect((await POST(input.request)).status).toBe(413);
      expect(input.seen).toEqual({ read: 2, cancelled: true });
    }
    expect(state.botDeps).not.toHaveBeenCalled();
    expect(state.handleUpdate).not.toHaveBeenCalled();
  });

  it("handles valid JSON up to the limit, including split multibyte text", async () => {
    const bytes = new TextEncoder().encode('{"text":"Ж"}');
    const padding = new Uint8Array(MAX - bytes.length).fill(32);
    const input = request([bytes.slice(0, 10), bytes.slice(10), padding]);
    const response = await POST(input.request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(state.handleUpdate).toHaveBeenCalledExactlyOnceWith({ text: "Ж" }, { test: true });
  });

  it("keeps acknowledging an update when handling fails without logging the failed command", async () => {
    const failure = Object.assign(new Error('ERR max requests limit exceeded, command was: ["set","student@example.com","private-state"]'), { name: "UpstashError" });
    state.handleUpdate.mockRejectedValue(failure);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await POST(request([new TextEncoder().encode("{}")]).request);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(log.mock.calls).toEqual([["[telegram] update failed: UpstashError: ERR max requests limit exceeded"]]);
    } finally {
      log.mockRestore();
    }
  });

  it("acknowledges malformed or empty JSON without invoking bot dependencies", async () => {
    for (const text of ["{", "null", ""]) {
      const input = request(text ? [new TextEncoder().encode(text)] : []);
      const response = await POST(input.request);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(state.botDeps).not.toHaveBeenCalled();
    expect(state.handleUpdate).not.toHaveBeenCalled();
  });
});
