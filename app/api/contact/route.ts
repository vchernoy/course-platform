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
  if (form === "too-large") return new NextResponse("Payload too large", { status: 413 });
  if (!form) return new NextResponse("Bad request", { status: 400 });

  const state = await submitContactForm(form, { ip: clientIp(request), origin: request.nextUrl.origin });

  if ((request.headers.get("accept") ?? "").includes("application/json")) return NextResponse.json({ state });
  // Back to the page the form is on, built from the slugs (never a URL from the form).
  const page = contactPagePath(form.get("site"), form.get("page")) ?? "/";
  return NextResponse.redirect(new URL(`${page}?contact=${state}#contact`, request.nextUrl.origin), 303);
}

/** Far above the form's own fields (name 100, message 4,000 characters, UTF-8 and form encoding). */
const MAX_BODY_BYTES = 16 * 1024;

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
