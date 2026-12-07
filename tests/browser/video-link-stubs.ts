// The video-link renewal (lib/video-link-actions.ts) in the browser harness: records each request
// and returns a new link to the fake player (tests/browser/fake-bunny-player.html), or a refusal
// when a test sets window.__renewDeny.
import type { RenewVideoLinkInput, RenewVideoLinkResult } from "@/lib/video-link";

const w = window as unknown as { __renewCalls?: RenewVideoLinkInput[]; __renewDeny?: string };
let issued = 1;

export async function renewVideoLinkAction(input: RenewVideoLinkInput): Promise<RenewVideoLinkResult> {
  (w.__renewCalls ??= []).push(input);
  if (w.__renewDeny) return { ok: false, message: w.__renewDeny };
  issued += 1;
  const ttl = Number(new URLSearchParams(location.search).get("ttl") ?? 3600);
  const now = Date.now();
  const expires = Math.floor(now / 1000) + ttl;
  return { ok: true, src: `${location.origin}/fake-bunny/embed/111/0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123?token=t${issued}&expires=${expires}`, expires, serverNowMs: now };
}
