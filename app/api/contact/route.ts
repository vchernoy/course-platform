import { NextResponse, type NextRequest } from "next/server";
import { contactPagePath, submitContactForm } from "@/lib/contact-submit";

/**
 * "Write to us" (`<ContactForm />` on site pages, lib/contact-submit.ts). Fields: `site`, `page`,
 * `offering` (must match a form on that page), `email` (ignored when signed in), `name`
 * (optional), `message`, and the hidden honeypot. Answers JSON `{ state }` to the form's script,
 * and without JavaScript redirects back to the page with `?contact=<state>#contact`.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  const form = await request.formData().catch(() => null);
  if (!form) return new NextResponse("Bad request", { status: 400 });

  const state = await submitContactForm(form, { ip: clientIp(request), origin: request.nextUrl.origin });

  if ((request.headers.get("accept") ?? "").includes("application/json")) return NextResponse.json({ state });
  // Back to the page the form is on, built from the slugs (never a URL from the form).
  const page = contactPagePath(form.get("site"), form.get("page")) ?? "/";
  return NextResponse.redirect(new URL(`${page}?contact=${state}#contact`, request.nextUrl.origin), 303);
}

/** The client's address as the platform's proxy reports it (Vercel sets x-forwarded-for). */
function clientIp(request: NextRequest): string | null {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || request.headers.get("x-real-ip")?.trim() || null;
}
