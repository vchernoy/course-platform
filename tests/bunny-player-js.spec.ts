/** The messages to and from Bunny's player (components/mdx/bunny-player/player-js.ts). */
import { describe, expect, it } from "vitest";
import { createPlayerJs, readPlayerMessage } from "../components/mdx/bunny-player/player-js";

const message = (event: unknown, value?: unknown) => ({ context: "player.js", version: "0.0.11", event, value });

describe("what the player says", () => {
  it("is read from JSON text or from an object", () => {
    for (const event of ["ready", "play", "pause", "ended", "error"]) {
      expect(readPlayerMessage(JSON.stringify(message(event)))).toEqual({ event });
      expect(readPlayerMessage(message(event, { any: 1 }))).toEqual({ event });
    }
    expect(readPlayerMessage(message("timeupdate", { seconds: 12.5, duration: 7200 }))).toEqual({ event: "timeupdate", seconds: 12.5 });
    expect(readPlayerMessage(message("timeupdate", { seconds: 0 }))).toEqual({ event: "timeupdate", seconds: 0 });
    expect(readPlayerMessage(message("timeupdate", { seconds: "12.5" }))).toEqual({ event: "timeupdate", seconds: 12.5 });
  });

  it("other events, and a position that is no position, are only a sign of life", () => {
    for (const event of ["getPaused", "seeked", "", undefined, 7]) expect(readPlayerMessage(message(event, true))).toEqual({ event: "other" });
    for (const value of [{ seconds: -1 }, { seconds: "x" }, { seconds: Infinity }, {}, null, undefined, 5]) {
      expect(readPlayerMessage(message("timeupdate", value))).toEqual({ event: "other" });
    }
  });

  it("anything that isn't player.js is no message", () => {
    for (const data of ["{", "", "null", "5", "[]", null, undefined, 5, {}, { event: "play" }, { context: "other", event: "play" }, '{"event":"play"}']) {
      expect(readPlayerMessage(data)).toBeNull();
    }
  });
});

describe("the player in the iframe", () => {
  function page(src = "https://player.test/embed/1/v?token=t1") {
    const posted: { text: string; origin: string }[] = [];
    const contentWindow = { postMessage: (text: string, origin: string) => void posted.push({ text, origin }) } as unknown as Window;
    const state = { iframe: { contentWindow } as HTMLIFrameElement | null, src };
    return { posted, contentWindow, state, player: createPlayerJs(() => state.iframe, () => state.src) };
  }

  it("gets its commands as JSON, for its own origin only", () => {
    const { player, posted } = page();
    player.seek(95.5);
    player.play();
    player.probe();
    expect(posted).toEqual([
      '{"context":"player.js","version":"0.0.11","method":"setCurrentTime","value":95.5}',
      '{"context":"player.js","version":"0.0.11","method":"play"}',
      '{"context":"player.js","version":"0.0.11","method":"getPaused","listener":"probe"}',
    ].map((text) => ({ text, origin: "https://player.test" })));
  });

  it("is asked for each event by its name", () => {
    const { player, posted } = page();
    player.subscribe();
    expect(posted.map((p) => JSON.parse(p.text))).toEqual(
      ["timeupdate", "play", "pause", "ended", "error"].map((e) => ({ context: "player.js", version: "0.0.11", method: "addEventListener", value: e, listener: e }))
    );
  });

  it("without an iframe or its window, commands go nowhere", () => {
    const { player, posted, state } = page();
    state.iframe = { contentWindow: null } as HTMLIFrameElement;
    player.play();
    state.iframe = null;
    player.subscribe();
    expect(posted).toEqual([]);
  });

  it("is believed only from its window and its origin", () => {
    const { player, contentWindow, state } = page();
    const e = { source: contentWindow, origin: "https://player.test", data: message("play") };
    expect(player.read(e)).toEqual({ event: "play" });
    expect(player.read({ ...e, source: {} as Window })).toBeNull();
    expect(player.read({ ...e, source: null })).toBeNull();
    expect(player.read({ ...e, origin: "https://evil.test" })).toBeNull();
    expect(player.read({ ...e, data: "hello" })).toBeNull();
    // The link was replaced by one on another host.
    state.src = "https://other.test/embed/1/v";
    expect(player.read(e)).toBeNull();
    state.iframe = null;
    expect(player.read(e)).toBeNull();
  });
});
