import { beforeEach, expect, it, vi } from "vitest";

/** The "Notify me" form's fields: an optional name for someone signed out (#400), nothing to type when signed in. */
const state = vi.hoisted(() => ({ email: undefined as string | undefined }));
vi.mock("@clerk/nextjs/server", async (orig) => ({ ...(await orig<object>()), auth: async () => ({ userId: state.email ? "user_a" : null }) }));
vi.mock("@/lib/authz", async (orig) => ({ ...(await orig<object>()), getCurrentUserEmail: async () => state.email }));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<object>()), customerOfOffering: () => "acme" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/p/course" }));

import { NotifyMe } from "@/components/NotifyMe";

const html = async (lang: "en" | "ru") => {
  const { prerender } = await import("react-dom/static");
  return new Response((await prerender(await NotifyMe({ offering: "course", lang }))).prelude).text();
};

beforeEach(() => {
  state.email = undefined;
  vi.stubEnv("KIT_API_KEY_ACME", "test-key");
});

it.each([
  ["en", "Your name (optional)"],
  ["ru", "Ваше имя (необязательно)"],
] as const)("signed out (%s): an optional name before the required email, honeypot unchanged", async (lang, label) => {
  const out = await html(lang);
  const field = /<label[^>]*>(?:(?!<\/label>)[\s\S])*name="name"[\s\S]*?<\/label>/.exec(out)![0];
  const input = /<input[^>]*>/.exec(field)![0];
  expect(field).toContain(label);
  expect(input).toContain('autoComplete="name"');
  expect(input).toContain('maxLength="100"');
  expect(input).not.toContain("required");
  expect(/<input[^>]*name="email"[^>]*>/.exec(out)![0]).toContain("required");
  expect(out.indexOf('name="name"')).toBeLessThan(out.indexOf('name="email"'));
  expect(out).toContain('name="website"');
});

it("the name's hint has both languages on a Russian page, for the Show English switch, and one on an English page", async () => {
  const ru = await html("ru");
  expect(ru).toContain('<span class="ap-ru">Ваше имя (необязательно)</span><span class="ap-en" lang="en">Your name (optional)</span>');
  // Nothing in one language only: a real placeholder or aria-label can't follow the switch.
  expect(/<input[^>]*name="name"[^>]*>/.exec(ru)![0]).not.toMatch(/[А-Яа-я]/);
  expect(await html("en")).not.toContain("Ваше имя");
});

it("signed in: one click, no name or email to type", async () => {
  state.email = "ann@example.com";
  const out = await html("en");
  expect(out).toContain("ann@example.com");
  expect(out).not.toContain('name="name"');
  expect(out).not.toContain('name="email"');
});
