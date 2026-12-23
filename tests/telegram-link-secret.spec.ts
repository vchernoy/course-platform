import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/offerings/[offeringSlug]/telegram/route";
import { readStartToken, telegramConfig } from "@/lib/telegram";
import { botDeps } from "@/lib/telegram-deps";

const UID = "user_2abcDEF0123456789xyzABCDEFg";
const WEBHOOK_SECRET = "webhook-secret-0123456789";

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: UID }), clerkClient: async () => ({}) }));
vi.mock("@/lib/authz", () => ({ canAccessOfferingNow: async () => true, getCurrentUserEmail: async () => "pat@example.org", offeringOpenNow: () => true }));
vi.mock("@/lib/offerings", () => ({ loadOffering: () => ({ telegram: { chatId: "-1001234567890" } }), listOfferingSlugs: () => [], offeringReleased: () => true }));

beforeEach(() => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
  vi.stubEnv("TELEGRAM_BOT_USERNAME", "my_bot");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", WEBHOOK_SECRET);
});
afterEach(() => vi.unstubAllEnvs());

const startToken = async () => {
  const res = await GET(new Request("https://example.org/offerings/basics/telegram"), { params: Promise.resolve({ offeringSlug: "basics" }) });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!).searchParams.get("start")!;
};
const now = () => Math.floor(Date.now() / 1000);

it("without TELEGRAM_LINK_SECRET the course page's links are signed and read with the webhook secret", async () => {
  vi.stubEnv("TELEGRAM_LINK_SECRET", "");
  const token = await startToken();
  const { linkSecret } = await botDeps(telegramConfig()!);
  expect(linkSecret).toBe(WEBHOOK_SECRET);
  expect(readStartToken(linkSecret, token, now())?.userId).toBe(UID);
});

it("with TELEGRAM_LINK_SECRET both sides use it", async () => {
  vi.stubEnv("TELEGRAM_LINK_SECRET", "link-secret-0123456789");
  const token = await startToken();
  const { linkSecret } = await botDeps(telegramConfig()!);
  expect(readStartToken(linkSecret, token, now())?.userId).toBe(UID);
  expect(readStartToken(WEBHOOK_SECRET, token, now())).toBeNull();
});
