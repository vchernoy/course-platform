import type { Frame } from "@playwright/test";

/**
 * Waits until the page has handled everything the fake player (fake-bunny-player.html) has sent it so far.
 *
 * The player's messages reach the page later, through postMessage: without this, a test that calls
 * the player and then moves the clock may move it before the page knows that the video is playing.
 * Messages are delivered in the order they were sent, so the page is done with them once a marker
 * sent after them, from the same frame, arrives. Any other message is not a sign of that.
 */
export async function playerMessagesHandled(player: Frame): Promise<void> {
  await player.evaluate(() => new Promise<void>((resolve) => {
    const marker = `fake-player-marker ${Math.random()}`;
    const onMessage = (e: MessageEvent) => {
      if (e.data !== marker) return;
      parent.removeEventListener("message", onMessage);
      resolve();
    };
    parent.addEventListener("message", onMessage);
    parent.postMessage(marker, "*");
  }));
}
