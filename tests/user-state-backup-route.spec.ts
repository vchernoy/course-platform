import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The daily backup job (app/api/cron/user-state-backup): what it alerts about. */
const { sendAlert, backupUserState } = vi.hoisted(() => ({ sendAlert: vi.fn(), backupUserState: vi.fn() }));
const { refreshLogExpiry, courseLogStore } = vi.hoisted(() => ({ refreshLogExpiry: vi.fn(), courseLogStore: vi.fn() }));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), sendAlert }));
vi.mock("@/lib/user-state", () => ({ userStateStore: () => ({}), allClerkUsers: async () => [], sweepClerkUsers: async () => ({ migrated: 0, failed: 0, clerkOnly: [] }) }));
vi.mock("@/lib/user-state-backup", () => ({ backupUserState }));
vi.mock("@/lib/course-log", () => ({ courseLogStore }));
vi.mock("@/lib/course-log-expiry", () => ({ refreshLogExpiry }));

import { GET } from "@/app/api/cron/user-state-backup/route";

const call = (token = "cron-secret") => GET(new Request("https://example.com/api/cron/user-state-backup", { headers: { authorization: `Bearer ${token}` } }));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron-secret");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  sendAlert.mockReset();
  backupUserState.mockReset();
  courseLogStore.mockReset().mockReturnValue({ log: true });
  refreshLogExpiry.mockReset().mockResolvedValue({ logs: 2, changed: 1, deleted: 1, unreadable: [] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the daily backup job", () => {
  it("refuses a wrong secret", async () => {
    expect((await call("other")).status).toBe(401);
    expect(backupUserState).not.toHaveBeenCalled();
  });

  it("is quiet when all went well", async () => {
    backupUserState.mockResolvedValue([{ customer: "acme", people: 3, result: "replaced" }]);
    expect(await (await call()).json()).toMatchObject({ ok: true });
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it("alerts about a much smaller copy, though the copy was written", async () => {
    backupUserState.mockResolvedValue([{ customer: "acme", people: 0, result: "replaced", shrunk: ["user-state"] }, { customer: "other", people: 2, result: "replaced" }]);
    expect(await (await call()).json()).toMatchObject({ ok: true });
    expect(sendAlert).toHaveBeenCalledTimes(1);
    const { title, details } = sendAlert.mock.calls[0]![0];
    expect(title).toBe("Student state backup is much smaller than before");
    expect(details.Customers).toBe("acme: user-state");
    expect(details["What to do"]).toContain("student-log");
    expect(details["What to do"]).toContain("at most 30 days");
  });

  it("sets when the course logs are deleted before it copies them", async () => {
    backupUserState.mockResolvedValue([{ customer: "acme", people: 3, logs: 1, result: "replaced" }]);
    expect(await (await call()).json()).toMatchObject({ ok: true, courseLog: { logs: 2, deleted: 1 } });
    expect(refreshLogExpiry.mock.invocationCallOrder[0]).toBeLessThan(backupUserState.mock.invocationCallOrder[0]!);
    expect(backupUserState).toHaveBeenCalledWith(expect.anything(), { courseLog: { log: true } });
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it("alerts when the access data can't be read or the expiry fails, and still copies", async () => {
    backupUserState.mockResolvedValue([{ customer: "acme", people: 3, result: "replaced" }]);
    refreshLogExpiry.mockResolvedValue({ logs: 2, changed: 0, deleted: 0, unreadable: ["acme"] });
    expect(await (await call()).json()).toMatchObject({ ok: false });
    expect(sendAlert.mock.calls[0]![0].details["Course log"]).toMatch(/access data of acme can't be read/);
    refreshLogExpiry.mockRejectedValue(new Error("down"));
    expect(await (await call()).json()).toMatchObject({ ok: false, courseLog: { error: "Error: down" } });
    expect(sendAlert.mock.calls[1]![0].details["Course log"]).toBe("Error: down");
    expect(backupUserState).toHaveBeenCalledTimes(2);
  });

  it("returns and alerts only safe diagnostic text when Redis cannot provide a backup", async () => {
    backupUserState.mockRejectedValue(Object.assign(new Error("Unable to parse response body: student@example.com private-state"), { name: "UpstashJSONParseError" }));
    const response = await call();
    expect(await response.json()).toMatchObject({ ok: false, error: "UpstashJSONParseError: Unable to parse response body" });
    expect(sendAlert.mock.calls[0]![0]).toEqual({ title: "Student state backup failed", details: { Error: "UpstashJSONParseError: Unable to parse response body" } });
  });

  it("alerts about a failed customer", async () => {
    backupUserState.mockResolvedValue([{ customer: "acme", people: 3, error: "GitHub: replacing the branch failed for acme/users (HTTP 403)" }]);
    expect(await (await call()).json()).toMatchObject({ ok: false });
    expect(sendAlert.mock.calls[0]![0].title).toBe("Student state backup incomplete");
  });
});
