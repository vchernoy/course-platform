/**
 * The player.js postMessage protocol that Bunny's embed implements: JSON messages with the context
 * "player.js". The page calls methods (play, setCurrentTime, getPaused, addEventListener); the player
 * sends events: ready, timeupdate { seconds, duration }, play, pause, ended, error.
 */

const PLAYERJS = { context: "player.js", version: "0.0.11" } as const;
const EVENTS = ["timeupdate", "play", "pause", "ended", "error"] as const;

/** What the player says. "other" means no more than that it is there, such as its answer to a probe. */
export type PlayerMessage =
  | { event: "ready" | "play" | "pause" | "ended" | "error" | "other" }
  /** The position in the video. */
  | { event: "timeupdate"; seconds: number };

/** Reads the data of a message; null when it isn't a player.js message. */
export function readPlayerMessage(data: unknown): PlayerMessage | null {
  let d = data;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  if (!d || typeof d !== "object" || (d as { context?: unknown }).context !== "player.js") return null;
  const { event, value } = d as { event?: unknown; value?: unknown };
  switch (event) {
    case "ready":
    case "play":
    case "pause":
    case "ended":
    case "error":
      return { event };
    case "timeupdate": {
      const seconds = Number((value as { seconds?: unknown } | null)?.seconds);
      return Number.isFinite(seconds) && seconds >= 0 ? { event, seconds } : { event: "other" };
    }
    default:
      return { event: "other" };
  }
}

/** Talks to the player that is in the iframe now, and to nobody else: `src` is the link it has loaded. */
export function createPlayerJs(iframe: () => HTMLIFrameElement | null, src: () => string) {
  const origin = () => new URL(src()).origin;
  const send = (method: string, value?: unknown, listener?: string) => {
    const w = iframe()?.contentWindow;
    if (!w) return;
    const msg = { ...PLAYERJS, method, ...(value === undefined ? {} : { value }), ...(listener ? { listener } : {}) };
    w.postMessage(JSON.stringify(msg), origin());
  };
  return {
    /** Asks the player to report its events. Asking twice is harmless. */
    subscribe() {
      for (const e of EVENTS) send("addEventListener", e, e);
    },
    /** Asks something that any player answers. */
    probe: () => send("getPaused", undefined, "probe"),
    seek: (seconds: number) => send("setCurrentTime", seconds),
    play: () => send("play"),
    /** What the player said, or null when the message isn't from it. */
    read(e: Pick<MessageEvent, "source" | "origin" | "data">): PlayerMessage | null {
      const frame = iframe();
      if (!frame || e.source !== frame.contentWindow) return null;
      if (e.origin !== origin()) return null;
      return readPlayerMessage(e.data);
    },
  };
}
