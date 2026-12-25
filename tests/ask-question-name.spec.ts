/** A question from the Help page keeps the name on the asker's account next to the email (#400), from one Clerk lookup. */
import { beforeEach, expect, it, vi } from "vitest";

type User = { firstName: string | null; lastName: string | null; primaryEmailAddress: object | null; emailAddresses: object[] };
const state = vi.hoisted(() => ({ user: null as unknown, lookups: 0, written: [] as Record<string, unknown>[], live: [] as unknown[], mails: [] as { text: string; html: string; subject: string }[] }));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_a" }), currentUser: async () => (state.lookups++, state.user) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/authz", async (orig) => ({
  ...(await orig<typeof import("@/lib/authz")>()),
  canViewOffering: async () => true,
  loadOfferingForViewer: async () => ({ offering: { title: "Course", modules: [] }, canEdit: false }),
}));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<object>()), customerOfOffering: () => "acme" }));
vi.mock("@/lib/admins", async (orig) => ({ ...(await orig<object>()), loadAdminsForCustomer: () => ({ admins: [] }) }));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => true,
  writeQuestion: async (_c: string, q: Record<string, unknown>) => (state.written.push(q), { result: "created", question: { ...q, id: "20270302-0123456789ab-1" } }),
}));
vi.mock("@/lib/live-store", () => ({ pushLive: async (_l: string, _s: string, q: unknown) => void state.live.push(q) }));
vi.mock("@/lib/question-throttle", () => ({ questionThrottle: async () => "ok", releaseQuestionThrottle: async () => undefined, noteQuestionLimit: () => undefined }));
vi.mock("@/lib/question-email", () => ({ fallbackRecipient: () => "support@example.com", sendQuestionEmail: async (_c: string, m: (typeof state.mails)[number]) => (state.mails.push(m), "sent") }));
vi.mock("@/lib/request-origin", () => ({ requestOrigin: async () => "https://site.example" }));

import { askQuestionAction } from "@/lib/help-actions";

const address = { emailAddress: "Ann@Example.com", verification: { status: "verified" } };
const user = (firstName: string | null, lastName: string | null): User => ({ firstName, lastName, primaryEmailAddress: address, emailAddresses: [address] });
const ask = () => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ offering: "course", topic: "technical", message: "Hi" })) f.set(k, v);
  return askQuestionAction(f).then(() => "returned", (e: Error) => e.message);
};

beforeEach(() => Object.assign(state, { user: null, lookups: 0, written: [], live: [], mails: [] }));

it("keeps the name, shows it in the team's email (not in the subject), and asks Clerk once", async () => {
  state.user = user("Ann", "<Lee>\n");
  expect(await ask()).toBe("REDIRECT /offerings/course/help?asked=ok#ask");
  expect(state.written[0]).toMatchObject({ email: "ann@example.com", name: "Ann <Lee>" });
  expect(state.live[0]).toMatchObject({ name: "Ann <Lee>" });
  expect(state.mails[0]!.text).toContain("From: Ann <Lee> <ann@example.com>");
  expect(state.mails[0]!.html).toContain("Ann &lt;Lee&gt; &lt;ann@example.com&gt;");
  expect(state.mails[0]!.subject).not.toContain("Ann");
  expect(state.lookups).toBe(1);
});

it("an account without a name, or with an email in its place: the question goes as before", async () => {
  for (const u of [user(null, null), user("ann@example.com", null)]) {
    state.user = u;
    expect(await ask()).toBe("REDIRECT /offerings/course/help?asked=ok#ask");
    expect(state.written.at(-1)).not.toHaveProperty("name");
    expect(state.mails.at(-1)!.text).toContain("From: ann@example.com");
  }
});
