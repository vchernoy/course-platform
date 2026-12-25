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
  const input = /<input[^>]*name="name"[^>]*>/.exec(out)![0];
  expect(input).toContain(`aria-label="${label}"`);
  expect(input).toContain('autoComplete="name"');
  expect(input).toContain('maxLength="100"');
  expect(input).not.toContain("required");
  expect(/<input[^>]*name="email"[^>]*>/.exec(out)![0]).toContain("required");
  expect(out.indexOf('name="name"')).toBeLessThan(out.indexOf('name="email"'));
  expect(out).toContain('name="website"');
});

it("signed in: one click, no name or email to type", async () => {
  state.email = "ann@example.com";
  const out = await html("en");
  expect(out).toContain("ann@example.com");
  expect(out).not.toContain('name="name"');
  expect(out).not.toContain('name="email"');
});
