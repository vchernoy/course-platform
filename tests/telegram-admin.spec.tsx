import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AdminTelegramPage from "@/app/admin/offerings/[offeringSlug]/telegram/page";

const calls = vi.hoisted(() => ({
  allowed: vi.fn(() => true),
  groups: vi.fn(() => [
    { slug: "mine", chatId: "-1001", title: "Course" },
    { slug: "another-customer", chatId: "-1001", title: "Other cohort" },
  ]),
  roster: vi.fn(),
  api: vi.fn(),
}));

vi.mock("next/navigation", () => ({ forbidden: () => { throw new Error("Denied"); } }));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "teacher@example.org" }));
vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: calls.allowed, canAdminConnectTelegramBot: () => false }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "my-site" }));
vi.mock("@/lib/offerings", () => ({ loadOffering: () => ({ title: "Course", telegram: { chatId: "-1001" } }) }));
vi.mock("@/lib/telegram", () => ({ telegramConfig: () => ({}), TelegramApi: calls.api }));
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
