"use client";

import { useEffect, useRef, useState } from "react";
import { requestVideoLink } from "@/lib/video-link-client";
import { localExpiryMs, renewalPlan, VIDEO_LINK_MESSAGES, withStartTime, type RenewVideoLinkInput } from "@/lib/video-link";

/**
 * A signed Bunny Stream embed that gets a new signed link from the server before its link expires,
 * and continues from the same position, paused or playing as before (rendered by VideoPlayer for
 * lesson videos from videos.yaml; the server re-checks access in lib/video-link-renew.ts).
 *
 * - Paused: the link is swapped once less than `lead` is left (lib/video-link.ts renewalPlan).
 * - Playing: swapped only `margin` before expiry (a brief reload), or as soon as it is paused.
 * - Already expired (the tab slept): renewed on visibilitychange, focus or play, from the last
 *   position seen in timeupdate events. After a sleep it resumes paused, unless play was pressed.
 * - No answer (offline, server errors): retried after 30 s, then 60 s, by every trigger alike; after
 *   three failures in a row it stops and asks the student to reload. Two successful renewals are
 *   always at least `minGap` apart.
 *
 * Talks to the player with the player.js postMessage protocol that Bunny's embed implements
 * (JSON messages with context "player.js": methods play, pause, setCurrentTime, addEventListener;
 * events ready, timeupdate { seconds, duration }, play, pause, ended, error).
 */

const PLAYERJS = { context: "player.js", version: "0.0.11" } as const;
const EVENTS = ["timeupdate", "play", "pause", "ended", "error"] as const;
/** Re-check at least this often, since timers in a sleeping tab fire late or not at all. */
const MAX_WAIT_MS = 60_000;
/** After a failed request (offline, server error), wait this long times the failures so far. */
const RETRY_MS = 30_000;
/** Give up after this many failed requests in a row. */
const MAX_FAILURES = 3;

type Props = {
  src: string;
  /** Server Unix seconds when `src` stops working. */
  expires: number;
  /** The server's clock when `src` was signed (ms), to correct for this browser's clock. */
  serverNowMs: number;
  ttlSeconds: number;
  title: string;
  renew: RenewVideoLinkInput;
};

type Trigger = "timer" | "wake" | "play" | "pause" | "error";

export function RenewingBunnyPlayer({ src: firstSrc, expires, serverNowMs, ttlSeconds, title, renew }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [link, setLink] = useState({ src: firstSrc, n: 0 });
  const [denied, setDenied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Player state lives in a ref: it changes on every timeupdate and must not re-render the iframe.
  // Set once from the first link; later props (a server refresh of the page) don't describe the
  // link that is actually loaded, so they are ignored.
  const live = useRef({
    src: firstSrc,
    first: { expires, serverNowMs },
    expiresAtMs: 0,
    time: 0,
    paused: true,
    busy: false,
    denied: false,
    retryAt: 0,
    failures: 0,
    /** When the last renewal succeeded (this browser's clock), for `minGap`. */
    renewedAt: 0,
    resume: null as { time: number; play: boolean } | null,
    seekTarget: null as { time: number; untilMs: number } | null,
  });
  const { offering, lesson, assetId } = renew;

  useEffect(() => {
    const st = live.current;
    if (st.expiresAtMs === 0) st.expiresAtMs = localExpiryMs(st.first.expires, st.first.serverNowMs, Date.now());
    const { lead, margin, minGap } = renewalPlan(ttlSeconds);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const playerOrigin = () => new URL(st.src).origin;
    const send = (method: string, value?: unknown, listener?: string) => {
      const w = iframeRef.current?.contentWindow;
      if (!w) return;
      const msg = { ...PLAYERJS, method, ...(value === undefined ? {} : { value }), ...(listener ? { listener } : {}) };
      w.postMessage(JSON.stringify(msg), playerOrigin());
    };
    const subscribe = () => {
      for (const e of EVENTS) send("addEventListener", e, e);
    };

    const schedule = () => {
      clearTimeout(timer);
      if (stopped || st.denied) return;
      const now = Date.now();
      const at = Math.max(st.expiresAtMs - (st.paused ? lead : margin) * 1000, notBefore());
      timer = setTimeout(() => evaluate("timer"), Math.min(MAX_WAIT_MS, Math.max(0, at - now)));
    };

    /** No request before this: the retry backoff after a failure, and `minGap` after a success. */
    const notBefore = () => Math.max(st.retryAt, st.renewedAt + minGap * 1000);

    /** `play`: resume playing (true), paused (false), or as the player is when the new link arrives. */
    const renewNow = async (play?: boolean) => {
      if (st.busy || stopped || st.denied) return;
      st.busy = true;
      clearTimeout(timer);
      const result = await requestVideoLink({ offering, lesson, assetId });
      st.busy = false;
      if (stopped) return;
      if (!result) {
        st.failures += 1;
        if (st.failures >= MAX_FAILURES) {
          // Stop asking; the current link keeps working until it expires.
          st.denied = true;
          setFailed(true);
          return;
        }
        st.retryAt = Date.now() + RETRY_MS * st.failures;
        schedule();
        return;
      }
      if (!result.ok) {
        st.denied = true;
        setDenied(result.message);
        return;
      }
      st.retryAt = 0;
      st.failures = 0;
      st.renewedAt = Date.now();
      st.expiresAtMs = localExpiryMs(result.expires, result.serverNowMs, Date.now());
      const resume = { time: st.time, play: play ?? !st.paused };
      st.resume = resume;
      // The new player starts paused; its play event (after the resume below) says when it runs.
      st.paused = true;
      st.src = withStartTime(result.src, resume.time);
      // A new iframe element (key), not a new src on the old one, so no history entry is added.
      setLink((l) => ({ src: st.src, n: l.n + 1 }));
      schedule();
    };

    const evaluate = (trigger: Trigger) => {
      if (stopped || st.busy || st.denied) return;
      const now = Date.now();
      const left = st.expiresAtMs - now;
      if (now < notBefore()) {
        schedule();
      } else if (left <= margin * 1000) {
        // Expired or about to: swap now. After a sleep, don't start playing on its own.
        void renewNow(trigger === "play" ? true : trigger === "wake" && left <= 0 ? false : undefined);
      } else if (left <= lead * 1000 && (st.paused || trigger === "error")) {
        void renewNow();
      } else {
        schedule();
      }
    };

    const onMessage = (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      if (e.origin !== playerOrigin()) return;
      let d: unknown = e.data;
      if (typeof d === "string") {
        try {
          d = JSON.parse(d);
        } catch {
          return;
        }
      }
      if (!d || typeof d !== "object" || (d as { context?: unknown }).context !== "player.js") return;
      const { event, value } = d as { event?: unknown; value?: unknown };
      if (event === "ready") {
        subscribe();
        const r = st.resume;
        st.resume = null;
        if (r) {
          if (r.time > 0) {
            send("setCurrentTime", r.time);
            st.seekTarget = { time: r.time, untilMs: Date.now() + 5000 };
          }
          if (r.play) send("play");
        }
      } else if (event === "timeupdate") {
        const seconds = Number((value as { seconds?: unknown } | null)?.seconds);
        if (!Number.isFinite(seconds) || seconds < 0) return;
        // Right after a swap, the new player may report 0 before the seek lands: keep the old position.
        const seek = st.seekTarget;
        if (seek && Date.now() < seek.untilMs && Math.abs(seconds - seek.time) > 5) return;
        st.seekTarget = null;
        st.time = seconds;
      } else if (event === "play") {
        st.paused = false;
        evaluate("play");
      } else if (event === "pause" || event === "ended") {
        st.paused = true;
        evaluate("pause");
      } else if (event === "error") {
        evaluate("error");
      }
    };

    const onWake = () => {
      if (document.visibilityState === "visible") evaluate("wake");
    };

    window.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
    // The player may have loaded (and sent "ready") before this ran; subscribing again is harmless.
    subscribe();
    evaluate("timer");
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("pageshow", onWake);
    };
  }, [offering, lesson, assetId, ttlSeconds]);

  if (denied) {
    return (
      <div data-video-link-denied className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-6 text-center text-sm text-zinc-600" role="status">
        {denied}
      </div>
    );
  }
  const player = (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-sm">
      <iframe
        key={link.n}
        ref={iframeRef}
        src={link.src}
        title={title}
        className="absolute inset-0 h-full w-full border-0"
        allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
        loading="lazy"
        // Bunny's allowed-domain check reads the Referer; send our origin to the player host.
        referrerPolicy="strict-origin-when-cross-origin"
        data-bunny-renewing
      />
    </div>
  );
  if (!failed) return player;
  // The player stays: its current link works until it expires.
  return (
    <>
      {player}
      <p data-video-link-failed role="status" className="mt-2 text-sm text-zinc-600">
        {VIDEO_LINK_MESSAGES.failed}
      </p>
    </>
  );
}
