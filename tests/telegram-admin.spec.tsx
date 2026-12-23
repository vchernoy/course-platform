import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AdminTelegramPage from "@/app/admin/offerings/[offeringSlug]/telegram/page";
import type { GroupOffering } from "@/lib/telegram-bot";

const calls = vi.hoisted(() => ({
  allowed: vi.fn(() => true),
  groups: vi.fn((): GroupOffering[] => [
    { slug: "mine", chatId: "-1001", title: "Course" },
    { slug: "another-customer", chatId: "-1001", title: "Other cohort" },
  ]),
  roster: vi.fn(),
  api: vi.fn(),
  config: vi.fn((): object | null => ({})),
}));

vi.mock("next/navigation", () => ({ forbidden: () => { throw new Error("Denied"); } }));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "teacher@example.org" }));
vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: calls.allowed, canAdminConnectTelegramBot: () => false }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "my-site" }));
vi.mock("@/lib/offerings", () => ({ loadOffering: () => ({ title: "Course", telegram: { chatId: "-1001" } }) }));
vi.mock("@/lib/telegram", () => ({ telegramConfig: calls.config, TelegramApi: calls.api }));
vi.mock("@/lib/students", () => ({
  loadStudentsForCustomer: () => ({ students: [] }),
  normalizeEmail: (e: string) => e,
  studentAllowsOffering: () => false,
  todayUtc: () => "2027-01-01",
}));
vi.mock("@/lib/person-names", () => ({ loadPersonNames: () => ({}) }));
vi.mock("@/lib/telegram-actions", () => ({}));
vi.mock("@/lib/telegram-deps", () => ({ telegramGroups: calls.groups, linkedUsers: calls.roster }));

const props = { params: Promise.resolve({ offeringSlug: "mine" }) };

it("checks access before inspecting conflicts, then shows a generic pause without looking up the chat", async () => {
  calls.allowed.mockReturnValueOnce(false);
  await expect(AdminTelegramPage(props)).rejects.toThrow("Denied");
  expect(calls.groups).not.toHaveBeenCalled();
  const html = renderToStaticMarkup(await AdminTelegramPage(props));
  expect(html).toContain("Telegram group paused");
  expect(html).not.toMatch(/another-customer|Other cohort|-1001/);
  expect(calls.api).not.toHaveBeenCalled();
  expect(calls.roster).not.toHaveBeenCalled();
});

it("a group assigned to another customer is paused the same way, without naming that customer", async () => {
  calls.groups.mockReturnValueOnce([{ slug: "mine", chatId: "-1001", title: "Course", customer: "my-site", chatOwner: "another-customer" }]);
  const html = renderToStaticMarkup(await AdminTelegramPage(props));
  expect(html).toContain("Telegram group paused");
  expect(html).toContain("assigned to another customer");
  expect(html).not.toMatch(/another-customer|my-site|-1001/);
  expect(calls.api).not.toHaveBeenCalled();
  expect(calls.roster).not.toHaveBeenCalled();
});

it("a group nobody lists isn't paused; the page says that it isn't assigned yet", async () => {
  calls.config.mockReturnValue(null); // the bot isn't set up: no Telegram calls on the page
  calls.groups.mockReturnValueOnce([{ slug: "mine", chatId: "-1001", title: "Course", customer: "my-site", chatOwner: null }]);
  const open = renderToStaticMarkup(await AdminTelegramPage(props));
  expect(open).not.toContain("Telegram group paused");
  expect(open).toContain("not assigned yet");
  calls.groups.mockReturnValueOnce([{ slug: "mine", chatId: "-1001", title: "Course", customer: "my-site", chatOwner: "my-site" }]);
  const assigned = renderToStaticMarkup(await AdminTelegramPage(props));
  expect(assigned).toContain("Group assigned to this customer");
  expect(assigned).not.toContain("not assigned yet");
});
