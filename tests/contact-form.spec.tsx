import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** `<ContactForm />` on site pages: id="contact", the page's language, and who sees the form. */
const state = vi.hoisted(() => ({ userId: null as string | null, email: undefined as string | undefined, redis: true, writable: true }));

vi.mock("@clerk/nextjs/server", async (orig) => ({ ...(await orig<object>()), auth: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/authz", async (orig) => ({ ...(await orig<object>()), getCurrentUserEmail: async () => state.email }));
vi.mock("@/lib/content-roots", async (orig) => ({
  ...(await orig<typeof import("@/lib/content-roots")>()),
  customerOfSite: (s: string) => (s === "promo" ? "acme" : null),
  customerOfOffering: (s: string) => (s === "investing-basics-next" ? "acme" : s === "theirs" ? "other" : null),
}));
vi.mock("@/lib/enrollment-writer", () => ({ enrollmentsWritable: () => state.writable }));
vi.mock("@/lib/contact-throttle", () => ({ throttleStore: () => (state.redis ? {} : null) }));

import { compileSitePageMdx } from "@/lib/mdx-site-compile";

async function html(source: string, opts: { language?: "en" | "ru"; preview?: boolean; pageSlug?: string } = {}) {
  const el: ReactElement = await compileSitePageMdx({ siteSlug: "promo", source, pageSlug: opts.pageSlug ?? "investing-for-beginners", ...opts });
  const { prerender } = await import("react-dom/static");
  const { prelude } = await prerender(el);
  return await new Response(prelude).text();
}

beforeEach(() => Object.assign(state, { userId: null, email: undefined, redis: true, writable: true }));

describe("<ContactForm /> on site pages", () => {
  it("renders with id=contact and the page's language (Russian)", async () => {
    const out = await html("Остались вопросы? [Напишите нам](#contact)\n\n<ContactForm offering=\"investing-basics-next\" />\n", { language: "ru" });
    expect(out).toContain('href="#contact"');
    expect(out).toContain('id="contact"');
    expect(out).toContain("Напишите нам");
    expect(out).toContain("Ваш email");
    expect(out).toContain("Отправить");
    expect(out).toContain('name="offering" value="investing-basics-next"');
    expect(out).toContain('name="page" value="investing-for-beginners"');
    expect(out).toContain('name="website"'); // honeypot
  });

  it("English by default; lang= overrides the page", async () => {
    const en = await html("<ContactForm />");
    expect(en).toContain("Write to us");
    expect(en).toContain("Your email");
    expect(await html('<ContactForm lang="en" />', { language: "ru" })).toContain("Write to us");
    expect(await html('<ContactForm lang="ru" />')).toContain("Напишите нам");
  });

  it("a signed-in visitor sees their verified email instead of a field", async () => {
    Object.assign(state, { userId: "user_1", email: "student@example.com" });
    const out = await html("<ContactForm />", { language: "ru" });
    expect(out).toContain("Ответим на");
    expect(out).toContain("student@example.com");
    expect(out).not.toContain('name="email"');
  });

  it("without Redis an anonymous visitor is asked to sign in; a signed-in one gets the form", async () => {
    state.redis = false;
    const ru = await html("<ContactForm />", { language: "ru" });
    expect(ru).toContain("Войдите");
    expect(ru).toContain(", чтобы написать нам.");
    expect(ru).toContain(`/sign-in?redirect_url=${encodeURIComponent("/s/promo/investing-for-beginners#contact")}`.replace(/&/g, "&amp;"));
    expect(ru).not.toContain("<form");
    expect(await html("<ContactForm />")).toContain("to write to us.");
    Object.assign(state, { userId: "user_1", email: "student@example.com" });
    expect(await html("<ContactForm />")).toContain("<form");
  });

  it("renders nothing until messages can be recorded; a placeholder in the admin preview", async () => {
    state.writable = false;
    expect(await html("<ContactForm />")).not.toContain("contact");
    expect(await html("<ContactForm />", { preview: true })).toContain("[Contact form]");
  });

  it("an expression offering is dropped like by the server: the form posts without one", async () => {
    for (const src of ['<ContactForm offering={"investing-basics-next"} />', '<ContactForm {...{ offering: "investing-basics-next" }} />']) {
      const out = await html(src);
      expect(out).toContain('id="contact"');
      expect(out).not.toContain('name="offering"');
    }
    const ok = await html('<ContactForm text="a -> b" offering="investing-basics-next" />');
    expect(ok).toContain("a -&gt; b");
    expect(ok).toContain('name="offering" value="investing-basics-next"');
  });

  it("an offering of another customer is a content error", async () => {
    expect(await html('<ContactForm offering="theirs" />')).toContain('data-content-error="ContactForm"');
  });
});
