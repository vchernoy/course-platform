/**
 * How long a recording has been playing in this browser, sent now and then for the course log (#395;
 * client-safe: no server imports). The server side is POST /api/course-log (lib/course-log-report.ts).
 *
 * Counts real time while the player says it is playing, not the position in the video: rewinding or
 * double speed changes nothing. Between two signs of life of the player at most MAX_GAP_MS counts, so
 * a laptop asleep in the middle of a video adds next to nothing.
 *
 * Sent sparingly: after the first minute, then every five, and what is left when the video is paused
 * or ends, or the page is hidden or left. An hour and a half in one go is about 20 small requests.
 */

export const FIRST_REPORT_SECONDS = 60;
export const REPORT_EVERY_SECONDS = 5 * 60;
/** Less than this isn't worth a request; it is kept for the next one. */
export const MIN_REPORT_SECONDS = 5;
/** The most one report counts for (the server enforces it): the interval and some room for a late one. */
export const MAX_REPORT_SECONDS = 6 * 60;
const MAX_GAP_MS = 30_000;

export class WatchTime {
  private playingSince: number | null = null;
  private pendingMs = 0;
  private reported = false;

  constructor(
    private readonly send: (seconds: number) => void,
    private readonly now: () => number = Date.now
  ) {}

  private count(): void {
    if (this.playingSince === null) return;
    const now = this.now();
    this.pendingMs += Math.min(Math.max(0, now - this.playingSince), MAX_GAP_MS);
    this.playingSince = now;
  }

  play(): void {
    this.count();
    this.playingSince ??= this.now();
  }

  /** The player reported its position: it is still playing (or not, when it was paused before). */
  tick(): void {
    this.count();
    if (this.pendingMs >= (this.reported ? REPORT_EVERY_SECONDS : FIRST_REPORT_SECONDS) * 1000) this.flush();
  }

  /** Paused, ended, or the player is being replaced. */
  stop(): void {
    this.count();
    this.playingSince = null;
    this.flush();
  }

  /** Sends what is counted so far; goes on counting while playing. */
  flush(): void {
    this.count();
    const seconds = Math.min(Math.floor(this.pendingMs / 1000), MAX_REPORT_SECONDS);
    if (seconds < MIN_REPORT_SECONDS) return;
    this.pendingMs -= seconds * 1000;
    this.reported = true;
    this.send(seconds);
  }
}
