import { localExpiryMs, type renewalPlan } from "@/lib/video-link";

/** Look at the link again at least this often, since timers in a sleeping tab fire late or not at all. */
const MAX_WAIT_MS = 60_000;
/** After a failed request (offline, server error), wait this long times the failures so far. */
const RETRY_MS = 30_000;
/** Give up after this many failed requests in a row. */
const MAX_FAILURES = 3;
/** Mounted this long after the document loaded: a client navigation, maybe from the router cache. */
const CLIENT_NAV_AFTER_MS = 60_000;

/** Why the link is looked at now. "silent": the loaded player says nothing (silence-watch.ts). */
export type Trigger = "timer" | "wake" | "play" | "pause" | "error" | "silent";

export type Situation = { now: number; paused: boolean; plan: ReturnType<typeof renewalPlan> };

export type Step =
  /** `play`: resume playing (true), paused (false), or as the player is when the new link arrives. */
  | { do: "renew"; play?: boolean }
  /** Look again after this time. */
  | { do: "wait"; ms: number }
  /** The player that replaced a silent one is silent too. */
  | { do: "note" }
  | { do: "nothing" };

/**
 * When to ask for a new link. Only decides: it has no timer, asks nobody and is told the time.
 *
 * - Paused: the link is swapped once less than `lead` is left (lib/video-link.ts renewalPlan).
 * - Playing: swapped only `margin` before expiry (a brief reload), or as soon as it is paused.
 * - Already expired (the tab slept): renewed as soon as the page is shown or focused again, or play is
 *   pressed. After a sleep the video resumes paused, unless play was pressed.
 * - No answer: retried after 30 s, then 60 s, by every trigger alike; after three failures in a row it
 *   stops. Two successful renewals are always at least `minGap` apart.
 * - A player that never answers (an expired link shows Bunny's error page, which sends no player.js
 *   messages), e.g. on a page restored from the router cache long after its link was signed, is renewed
 *   once, and not again until a player answers, so it can't loop.
 * - Mounted by a client navigation (not the first page load), it also renews at once when a
 *   conservative estimate leaves less than `lead`.
 */
export function createRenewalRules(first: { expires: number; serverNowMs: number }) {
  /** When the loaded link stops working, on this browser's clock. Counted from the first start. */
  let expiresAtMs = 0;
  /** A request is on its way. */
  let asking = false;
  /** Refused, or too many failures: nothing more is asked. */
  let over = false;
  let failures = 0;
  /** No request before this, after a failure. */
  let retryAt = 0;
  /** When the last renewal succeeded (this browser's clock), for `minGap`. */
  let renewedAt = 0;
  /** The loaded player says nothing. */
  let silent = false;
  /** A renewal for a silent player was made, and no player has answered since. */
  let renewedForSilence = false;
  let onAbandoned = () => {};

  const notBefore = ({ plan }: Situation) => Math.max(retryAt, renewedAt + plan.minGap * 1000);

  /** The player says nothing and hasn't been renewed for that: the age of its link doesn't matter. */
  const dueForSilence = () => silent && !renewedForSilence;

  /** How long to wait before looking at the link again. */
  const waitMs = (at: Situation) => {
    const old = expiresAtMs - (at.paused ? at.plan.lead : at.plan.margin) * 1000;
    const due = Math.max(dueForSilence() ? 0 : old, notBefore(at));
    return Math.min(MAX_WAIT_MS, Math.max(0, due - at.now));
  };

  const next = (trigger: Trigger, at: Situation): Step => {
    if (trigger === "silent") {
      if (renewedForSilence) return { do: "note" };
      silent = true;
    }
    if (asking || over) return { do: "nothing" };
    if (at.now < notBefore(at)) return { do: "wait", ms: waitMs(at) };
    if (dueForSilence()) return { do: "renew", play: false };
    const left = expiresAtMs - at.now;
    if (left <= at.plan.margin * 1000) {
      // Expired or about to: swap now. After a sleep, don't start playing on its own.
      if (trigger === "play") return { do: "renew", play: true };
      return trigger === "wake" && left <= 0 ? { do: "renew", play: false } : { do: "renew" };
    }
    if (left <= at.plan.lead * 1000 && (at.paused || trigger === "error")) return { do: "renew" };
    return { do: "wait", ms: waitMs(at) };
  };

  return {
    waitMs,
    next,
    /** The player is mounted, `pageAgeMs` after the document loaded. In strict mode, twice. */
    start(pageAgeMs: number, at: Situation): Step {
      expiresAtMs ||= localExpiryMs(first.expires, first.serverNowMs, at.now);
      // Mounted by a client navigation: the first link may come from the router cache, signed long ago.
      // Count from the server's expiry on this browser's clock too, and take the earlier.
      const conservativeLeft = Math.min(first.expires * 1000, expiresAtMs) - at.now;
      const maybeOld = renewedAt === 0 && pageAgeMs > CLIENT_NAV_AFTER_MS && conservativeLeft <= at.plan.lead * 1000;
      return maybeOld && !asking && !over ? { do: "renew", play: false } : next("timer", at);
    },
    /** The player said something. */
    playerAnswered() {
      silent = false;
      renewedForSilence = false;
    },
    /** A new link is being asked for. */
    asked() {
      asking = true;
      if (silent) renewedForSilence = true;
    },
    /** The server gave a new link, which is loaded now. */
    renewed(link: { expires: number; serverNowMs: number }, now: number) {
      asking = false;
      failures = 0;
      retryAt = 0;
      renewedAt = now;
      expiresAtMs = localExpiryMs(link.expires, link.serverNowMs, now);
      silent = false;
    },
    /** The server refused. */
    refused() {
      asking = false;
      over = true;
    },
    /** The request failed. False when it was the last one; the loaded link keeps working until it expires. */
    failed(now: number): boolean {
      asking = false;
      // A failed request doesn't use up the one renewal for a silent player.
      if (silent) renewedForSilence = false;
      failures += 1;
      over = failures >= MAX_FAILURES;
      if (!over) retryAt = now + RETRY_MS * failures;
      return !over;
    },
    /** The player was stopped before the answer came, so the answer isn't used. */
    abandoned() {
      asking = false;
      if (silent) renewedForSilence = false;
      onAbandoned();
    },
    /** Meanwhile the player may have been started again and have asked for nothing. It looks again then. */
    whenAbandoned(look: () => void) {
      onAbandoned = look;
    },
  };
}

export type RenewalRules = ReturnType<typeof createRenewalRules>;
