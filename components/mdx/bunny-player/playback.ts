/** After a seek, a position this far from it is not the player's answer to it yet, for a while. */
const SEEK_TOLERANCE_SECONDS = 5;
const SEEK_TIMEOUT_MS = 5000;

/**
 * Where the student is in the video and whether it plays, and how the player with the next link goes
 * on from there.
 */
export function createPlayback() {
  let seconds = 0;
  let paused = true;
  /** What the player that is being loaded does when it is ready. */
  let resume: { seconds: number; play: boolean } | null = null;
  let seek: { seconds: number; untilMs: number } | null = null;
  return {
    isPaused: () => paused,
    started() {
      paused = false;
    },
    stopped() {
      paused = true;
    },
    /** The player reports its position. False when it isn't the student's. */
    position(reported: number, now: number): boolean {
      // Right after a swap, the new player may report 0 before the seek lands: keep the old position.
      if (seek && now < seek.untilMs && Math.abs(reported - seek.seconds) > SEEK_TOLERANCE_SECONDS) return false;
      seek = null;
      seconds = reported;
      return true;
    },
    /**
     * A new player is loaded in place of this one. It will play if `play`, or as this one does now.
     * Returns the position it has to start from.
     */
    replaced(play = !paused): number {
      resume = { seconds, play };
      // The new player starts paused; its play event (after the resume below) says when it runs.
      paused = true;
      return seconds;
    },
    /** The player is ready: a new one goes on where the old one was. Only once: a player may say it again. */
    resumeOn(player: { seek(seconds: number): void; play(): void }, now: number) {
      const r = resume;
      resume = null;
      if (!r) return;
      if (r.seconds > 0) {
        player.seek(r.seconds);
        seek = { seconds: r.seconds, untilMs: now + SEEK_TIMEOUT_MS };
      }
      if (r.play) player.play();
    },
  };
}

export type Playback = ReturnType<typeof createPlayback>;
