import { inboundConfig, verifyWebhookSignature } from "@/lib/inbound-email";
import { handleInboundEvent, inboundStore } from "@/lib/inbound-handle";

export const runtime = "nodejs";
/** Below the handler's lease (lib/inbound-handle.ts LEASE_SECONDS), so a killed run lets go of it. */
export const maxDuration = 60;

/** The webhook is metadata only (the body is fetched from Resend); anything bigger isn't one. */
const MAX_BODY_BYTES = 256 * 1024;

/**
 * Resend inbound (#203, lib/inbound-handle.ts): the `email.received` webhook, signed by Svix with
 * RESEND_WEBHOOK_SECRET. 404 while replies by email aren't set up (lib/inbound-email.ts
 * inboundConfig), 401 for anything not signed with the secret (or signed more than 5 minutes ago),
 * else 200 once handled. A 5xx (Resend unreachable, the users source failed) makes Resend send the
 * event again later. Not behind Clerk: middleware.ts protects only pages.
 */
export async function POST(request: Request) {
  const config = inboundConfig();
  if (!config) return new Response("Not found", { status: 404 });
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return new Response("Too large", { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return new Response("Too large", { status: 413 });
  const signed = verifyWebhookSignature(
    config.webhookSecret,
    { id: request.headers.get("svix-id"), timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature") },
    body
  );
  if (!signed) return new Response("Unauthorized", { status: 401 });
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return Response.json({ ok: true, result: "ignored" });
  }
  const outcome = await handleInboundEvent(event, { config, store: inboundStore(), siteOrigin: siteOrigin(request) });
  return Response.json({ ok: outcome.status === 200, result: outcome.result }, { status: outcome.status });
}

/** The site's origin as the platform's proxy reports it, for links in the emails sent from here. */
function siteOrigin(request: Request): string {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  const proto = request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "");
  return `${proto.split(",")[0]!.trim()}://${host.split(",")[0]!.trim()}`;
}
