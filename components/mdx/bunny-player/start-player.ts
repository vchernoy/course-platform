import { sendCourseUse } from "@/lib/course-log-client";
import { requestVideoLink } from "@/lib/video-link-client";
import { renewalPlan, withStartTime, type RenewVideoLinkInput } from "@/lib/video-link";
import { WatchTime } from "@/lib/watch-time";
import { createPlayback, type Playback } from "./playback";
import { createPlayerJs } from "./player-js";
import { createRenewalRules, type RenewalRules } from "./renewal-rules";
import { createRenewals } from "./renewals";
import { createSilenceWatch, type SilenceWatch } from "./silence-watch";
import { watchPage } from "./watch-page";

/** What is known about the player and its link. It outlives a start: see startPlayer. */
export type PlayerMemory = { rules: RenewalRules; playback: Playback; silence: SilenceWatch };

/** `first` is the link that the page was rendered with. */
export const createPlayerMemory = (first: { expires: number; serverNowMs: number }): PlayerMemory => ({
  rules: createRenewalRules(first),
  playback: createPlayback(),
  silence: createSilenceWatch(),
});

/** What the student sees. */
export type PlayerView = {
  iframe: () => HTMLIFrameElement | null;
  /** The link in the iframe, or the one that is about to be. */
  src: () => string;
  /** Replaces the iframe by one with this link. */
  load: (src: string) => void;
  showRefusal: (message: string) => void;
  showFailed: () => void;
  showNotReady: (shown: boolean) => void;
};

/**
 * Connects the player in the iframe with the renewal of its link and with the course log. May be
 * called again with the same memory after a stop (React's strict mode does that at once): it then
 * goes on from what is known.
 */
export function startPlayer({ memory: { rules, playback, silence }, view, video, ttlSeconds }: {
  memory: PlayerMemory; view: PlayerView; video: RenewVideoLinkInput; ttlSeconds: number;
}) {
  const player = createPlayerJs(view.iframe, view.src);
  const watched = new WatchTime((seconds) => sendCourseUse({ offering: video.offering, lesson: video.lesson, kind: "video", assetId: video.assetId, seconds }));
  // A second start while the video plays: no "play" will come.
  if (!playback.isPaused()) watched.play();
  const renewals = createRenewals({
    rules,
    plan: renewalPlan(ttlSeconds),
    isPaused: playback.isPaused,
    request: () => requestVideoLink(video),
    onLink(src, play) {
      const from = playback.replaced(play);
      watched.stop();
      silence.replaced();
      view.load(withStartTime(src, from));
    },
    onRefused: view.showRefusal,
    onGivenUp: view.showFailed,
    onStillSilent: () => view.showNotReady(true),
  });

  const onMessage = (e: MessageEvent) => {
    const message = player.read(e);
    if (!message) return;
    silence.heard();
    renewals.playerAnswered();
    view.showNotReady(false);
    switch (message.event) {
      case "ready":
        player.subscribe();
        playback.resumeOn(player, Date.now());
        break;
      case "timeupdate":
        if (playback.position(message.seconds, Date.now())) watched.tick();
        break;
      case "play":
        playback.started();
        watched.play();
        renewals.check("play");
        break;
      case "pause":
      case "ended":
        playback.stopped();
        watched.stop();
        renewals.check("pause");
        break;
      case "error":
        renewals.check("error");
    }
  };
  window.addEventListener("message", onMessage);
  const stopWatchingPage = watchPage({ onShown: () => renewals.check("wake"), onLeaving: () => watched.flush() });

  // The player may have loaded (and sent "ready") before this ran; subscribing again is harmless.
  player.subscribe();

  const onSilent = () => renewals.check("silent");
  // Only the first iframe is probed: it may have sent "ready" before this page listened. A swapped-in
  // one is always heard from the start, and its load event may come before its "ready" message
  // (WebKit), so probing it would only add a stray call.
  const onFirstLoad = () => silence.loaded(onSilent, player.probe);
  // The first iframe may have loaded before this ran (no load event then). A lazy one that is out
  // of view hasn't loaded yet: its load event starts the watch.
  const first = view.iframe();
  first?.addEventListener("load", onFirstLoad);
  const rect = first?.getBoundingClientRect();
  if (rect && rect.bottom > 0 && rect.top < window.innerHeight) onFirstLoad();

  renewals.start(performance.now());

  return {
    /** A swapped-in iframe has loaded. */
    onSwappedLoad: () => silence.loaded(onSilent),
    stop() {
      watched.stop();
      renewals.stop();
      silence.stop();
      first?.removeEventListener("load", onFirstLoad);
      window.removeEventListener("message", onMessage);
      stopWatchingPage();
    },
  };
}
