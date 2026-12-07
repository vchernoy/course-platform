// POST /api/video-link (lib/video-link-client.ts) in the browser harness: records each request and
// returns a new link to the fake player (tests/browser/fake-bunny-player.html). A test can set
// window.__renewDeny (a refusal message) or window.__renewFail (no answer, as when offline).
// ?skew=<seconds> makes the "server" clock that far behind this browser's.
import type { RenewVideoLinkInput, RenewVideoLinkResult } from "@/lib/video-link";

const w = window as unknown as { __renewCalls?: RenewVideoLinkInput[]; __renewDeny?: string; __renewFail?: boolean };
let issued = 1;

export async function requestVideoLink(input: RenewVideoLinkInput): Promise<RenewVideoLinkResult | null> {
  (w.__renewCalls ??= []).push(input);
  if (w.__renewFail) return null;
  if (w.__renewDeny) return { ok: false, message: w.__renewDeny };
  issued += 1;
  const q = new URLSearchParams(location.search);
  const ttl = Number(q.get("ttl") ?? 3600);
  const serverNow = Date.now() - Number(q.get("skew") ?? 0) * 1000;
  const expires = Math.floor(serverNow / 1000) + ttl;
  // window.__renewDead: the new link is dead too (its player never talks player.js).
  const dead = (w as { __renewDead?: boolean }).__renewDead ? "&noready=1" : "";
  return { ok: true, src: `${location.origin}/fake-bunny/embed/111/0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123?token=t${issued}&expires=${expires}${dead}`, expires, serverNowMs: serverNow };
}
