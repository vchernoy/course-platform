import { logicalRequestPath } from "@/lib/site-mount";
import { NextResponse, type NextRequest } from "next/server";
import { contactPagePath } from "@/lib/contact";
import { submitContactForm } from "@/lib/contact-submit";

/**
 * "Write to us" (`<ContactForm />` on site pages, lib/contact-submit.ts). Fields: `site`, `page`,
 * `offering` (must match a form on that page), `email` (ignored when signed in), `name`
 * (optional), `message`, and the hidden honeypot. Answers JSON `{ state }` to the form's script,
 * and without JavaScript redirects back to the page with `?contact=<state>#contact`.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  const form = await readSmallForm(request);
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const back = (page: string, state: string) => NextResponse.redirect(new URL(`${page}?contact=${state}#contact`, request.nextUrl.origin), 303);
  if (form === "too-large") {
    // The form's script gets a plain 413. A post without JavaScript goes back to the page it came from
    // (the same-origin Referer, when it is a site page; the body wasn't read) with "too long".
    if (wantsJson) return new NextResponse("Payload too large", { status: 413 });
    return back(refererPagePath(request) ?? "/", "long");
  }
  if (!form) return new NextResponse("Bad request", { status: 400 });

  const state = await submitContactForm(form, { ip: clientIp(request), origin: request.nextUrl.origin });

  if (wantsJson) return NextResponse.json({ state });
  // Back to the page the form is on, built from the slugs (never a URL from the form).
  return back(contactPagePath(form.get("site"), form.get("page")) ?? "/", state);
}

/**
 * Above the largest valid post. Without JavaScript the form is sent urlencoded, where each UTF-8 byte
 * outside ASCII takes 3: a 4,000-character message is up to 36 KB (CJK, 9 bytes a character;
 * Cyrillic 6, ~24 KB), a 100-character name under 1 KB, the other fields a few hundred bytes.
 */
const MAX_BODY_BYTES = 64 * 1024;

/** The site page a request came from, by its same-origin Referer, rebuilt from the slugs; else null. */
function refererPagePath(request: NextRequest): string | null {
  let url: URL;
  try {
    url = new URL(request.headers.get("referer") ?? "");
  } catch {
    return null;
  }
  if (url.origin !== request.nextUrl.origin) return null;
  const m = /^\/s\/([^/]+)(?:\/([^/]+))?\/?$/.exec(logicalRequestPath(url.pathname));
  return m ? contactPagePath(m[1], m[2] ?? "index") : null;
}

/**
 * The posted form, read only up to MAX_BODY_BYTES: a bigger Content-Length is refused before
 * reading, and a body without one (chunked) stops being read once past the limit.
 */
async function readSmallForm(request: NextRequest): Promise<FormData | "too-large" | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return "too-large";
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
    if (done || !value) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return "too-large";
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  const type = request.headers.get("content-type") ?? "";
  return new Response(body, { headers: { "content-type": type } }).formData().catch(() => null);
}

/** The client's address as the platform's proxy reports it (Vercel sets x-forwarded-for). */
function clientIp(request: NextRequest): string | null {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || request.headers.get("x-real-ip")?.trim() || null;
}
