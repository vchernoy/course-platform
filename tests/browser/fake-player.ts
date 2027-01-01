import type { Frame } from "@playwright/test";

/**
 * The page and the fake player (fake-bunny-player.html) talk through postMessage, so what one says
 * reaches the other later. A test that doesn't wait for that may move the clock before the page knows
 * that the video is playing, or call the player before the page has subscribed to its events.
 *
 * Messages are delivered in the order they were sent, so everything sent to a window so far has been
 * handled once a marker sent after it, from the same side, arrives. Any other message is not a sign
 * of that. Runs in the browser, on the side that sends: in the page with the player's iframe, or in
 * the player with null. One call to the browser, because the page's clock runs on meanwhile.
 */
const markerArrives = (iframe: Node | null) => new Promise<void>((resolve) => {
  const to = iframe ? (iframe as HTMLIFrameElement).contentWindow! : parent;
  const marker = `fake-player-marker ${Math.random()}`;
  const onMessage = (e: MessageEvent) => {
    if (e.data !== marker) return;
    to.removeEventListener("message", onMessage);
    resolve();
  };
  to.addEventListener("message", onMessage);
  to.postMessage(marker, "*");
});

/** Waits until the page has handled everything the player has sent it so far. */
export async function playerMessagesHandled(player: Frame): Promise<void> {
  await player.evaluate(markerArrives, null);
}

/** Waits until the player has handled everything the page has sent it so far. */
export async function pageMessagesHandled(player: Frame): Promise<void> {
  await (await player.frameElement()).evaluate(markerArrives);
}
