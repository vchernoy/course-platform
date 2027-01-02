"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { VIDEO_LINK_MESSAGES, type RenewVideoLinkInput } from "@/lib/video-link";
import { createPlayerMemory, startPlayer } from "./bunny-player/start-player";

/**
 * A signed Bunny Stream embed that gets a new signed link from the server before its link expires,
 * and continues from the same position, paused or playing as before (rendered by VideoPlayer for
 * lesson videos from videos.yaml; the server re-checks access in lib/video-link-renew.ts).
 *
 * The component only shows the player and the notes. The rest is in bunny-player/:
 *
 * - renewal-rules.ts: when to ask for a new link. renewals.ts: the timer and the request.
 * - playback.ts: where the video is, and how it goes on after a swap.
 * - silence-watch.ts: a player that never answers, such as Bunny's error page for an expired link.
 * - player-js.ts: the messages to and from the player.
 * - start-player.ts connects them, also with the count of how long the video has been playing for the
 *   student's course log (lib/watch-time.ts), which changes nothing about the player.
 *
 * When the requests for a new link keep failing, a note asks the student to reload. When the renewed
 * player doesn't answer either, a note under it says what to do if the video doesn't start. Silence has
 * harmless causes as well, and a silent player may work, so the note accuses nothing, and the player
 * stays as it is above it. It goes with the first message from the player.
 */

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

export function RenewingBunnyPlayer({ src: firstSrc, expires, serverNowMs, ttlSeconds, title, renew }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  /** Set by the effect: the swapped-in iframe's load event (client-rendered, so onLoad fires). */
  const onSwappedLoad = useRef<(() => void) | null>(null);
  const [link, setLink] = useState({ src: firstSrc, n: 0 });
  /** The same link as in `link`, but at once: the player's messages are checked against its origin. */
  const srcRef = useRef(firstSrc);
  const [denied, setDenied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  /** The renewed player hasn't answered either; why isn't known (VIDEO_LINK_MESSAGES.notReady). */
  const [notReady, setNotReady] = useState(false);
  // What is known about the player isn't React state: it changes on every timeupdate and must not
  // re-render the iframe. It starts from the first link; later props (a server refresh of the page)
  // don't describe the link that is actually loaded, so they are ignored.
  const [memory] = useState(() => createPlayerMemory({ expires, serverNowMs }));
  const { offering, lesson, assetId } = renew;

  useEffect(() => {
    const player = startPlayer({
      memory,
      view: {
        iframe: () => iframeRef.current,
        src: () => srcRef.current,
        load(src) {
          srcRef.current = src;
          // A new iframe element (key), not a new src on the old one, so no history entry is added.
          // At once: until then, a last message of the old player would count as the new one's.
          flushSync(() => setLink((l) => ({ src, n: l.n + 1 })));
        },
        showRefusal: setDenied,
        showFailed: () => setFailed(true),
        showNotReady: setNotReady,
      },
      video: { offering, lesson, assetId },
      ttlSeconds,
    });
    onSwappedLoad.current = player.onSwappedLoad;
    return () => {
      onSwappedLoad.current = null;
      player.stop();
    };
  }, [memory, offering, lesson, assetId, ttlSeconds]);

  if (denied) {
    return (
      <div data-video-link-denied className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-6 text-center text-sm text-zinc-600" role="status">
        {denied}
      </div>
    );
  }
  // The player stays with a note under it: its current link works until it expires.
  return (
    <>
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-sm">
        <iframe
          key={link.n}
          ref={iframeRef}
          src={link.src}
          onLoad={link.n > 0 ? () => onSwappedLoad.current?.() : undefined}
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
      {failed ? (
        <p data-video-link-failed role="status" className="mt-2 text-sm text-zinc-600">
          {VIDEO_LINK_MESSAGES.failed}
        </p>
      ) : notReady ? (
        <p data-video-not-ready role="status" className="mt-2 text-sm text-zinc-600">
          {VIDEO_LINK_MESSAGES.notReady}
        </p>
      ) : null}
    </>
  );
}
