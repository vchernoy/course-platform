/** A loaded player that sends no player.js message for this long is taken to be a dead link. */
const READY_TIMEOUT_MS = 10_000;

/** Notices a player that says nothing after it has loaded. */
export function createSilenceWatch() {
  /** The current player has sent a message. */
  let answers = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    /**
     * The iframe has loaded: a live player sends "ready", or answers the `probe`, within the timeout.
     * Otherwise `onSilent` is called.
     */
    loaded(onSilent: () => void, probe?: () => void) {
      clearTimeout(timer);
      if (answers) return;
      probe?.();
      timer = setTimeout(onSilent, READY_TIMEOUT_MS);
    },
    /** The player said something. */
    heard() {
      answers = true;
      clearTimeout(timer);
    },
    /** A new player takes the place of this one. Its own load starts the time again. */
    replaced() {
      answers = false;
      clearTimeout(timer);
    },
    stop() {
      clearTimeout(timer);
    },
  };
}

export type SilenceWatch = ReturnType<typeof createSilenceWatch>;
