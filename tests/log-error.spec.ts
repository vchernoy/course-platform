/** Server log lines about a failed Redis command never hold the command (lib/log-error.ts, #406). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Redis } from "@upstash/redis";

const state = vi.hoisted(() => ({ after: [] as (() => Promise<void>)[], sendAlert: vi.fn(async (_alert: unknown) => undefined) }));

/** As the Upstash client words it. */
const failure = vi.hoisted(() => () => {
  const e = new Error('ERR max requests limit exceeded, command was: ["evalsha","…","1","ap:user:x","student@example.com","{\\"progress\\":{\\"secret-page\\":1}}"]');
  e.name = "UpstashError";
  return e;
});

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void state.after.push(fn) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_1" }), currentUser: async () => ({ id: "user_1" }), clerkClient: async () => ({}) }));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), sendAlert: state.sendAlert }));
vi.mock("@/lib/authz", () => ({
  getCurrentUserEmail: async () => "student@example.com",
  canViewOffering: async () => true,
  viewAsFor: async () => null,
  loadOfferingForViewer: async () => ({ offering: { modules: [{ slug: "m1", lessons: [{ slug: "lesson-1" }] }] }, canEdit: false }),
}));
vi.mock("@/lib/course-log-visit", () => ({ logCourseUse: async () => undefined }));
vi.mock("@/lib/offerings", () => ({ loadOffering: () => ({ modules: [] }), loadLessonSource: () => "" }));
vi.mock("@/lib/progress-store", () => ({ savePageDone: () => Promise.reject(failure()), currentLastPages: async () => ({}) }));
vi.mock("@/lib/mdx-lesson-compile", () => ({ lessonRemarkPlugins: () => [], prepareLessonMdxSource: (s: string) => s }));
vi.mock("@/lib/mdx-self-test-blocks", () => ({ selfTestsInSource: () => [{ id: "0123456789", questions: 5, title: "Check yourself" }] }));
vi.mock("@/lib/self-test-store", () => ({ saveSelfTestResult: () => Promise.reject(failure()) }));
vi.mock("@/lib/user-state", async (orig) => ({ ...(await orig<typeof import("@/lib/user-state")>()), patchState: () => Promise.reject(failure()) }));

import { rememberLastPage } from "@/lib/last-page-visit";
import { logErrorText } from "@/lib/log-error";
import { setPageDoneAction } from "@/lib/progress-actions";
import { saveSelfTestResultAction } from "@/lib/self-test-actions";
import { alertUserState, resetUserStateAlerts } from "@/lib/user-state";

let lines: string[];
beforeEach(() => {
  lines = [];
  state.after = [];
  state.sendAlert.mockClear();
  resetUserStateAlerts();
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
});
afterEach(() => vi.restoreAllMocks());

describe("logErrorText", () => {
  it("gives the name and the message, without the command, the answer or an email", () => {
    expect(logErrorText(failure())).toBe("UpstashError: ERR max requests limit exceeded");
    expect(logErrorText(new Error('Unable to parse response body: {"result":"student state"}'))).toBe("Error: Unable to parse response body");
    expect(logErrorText(new TypeError("no such user a.b@example.com"))).toBe("TypeError: no such user [email]");
    expect(logErrorText(new Error("x".repeat(500)))).toHaveLength(200);
    // Something thrown that isn't an error could be anything.
    expect(logErrorText("student@example.com")).toBe("failed");
    const notYaml = Object.assign(new Error('Missing closing "quote at line 2, column 11:\n\npasscode: "s3cret\n          ^\n'), { name: "YAMLParseError" });
    expect(logErrorText(notYaml)).toBe('YAMLParseError: Missing closing "quote at line 2, column 11:');
    notYaml.message = notYaml.message.replace("s3cret", "the last command was: git push");
    expect(logErrorText(notYaml)).toBe('YAMLParseError: Missing closing "quote at line 2, column 11:');
  });
  it("does not trust arbitrary Redis error prefixes or error names", () => {
    const e = Object.assign(new Error('ERR student@example.com {"progress":"private-page"}, command was: ["set"]'), { name: "UpstashError" });
    expect(logErrorText(e)).toBe("UpstashError: Redis command failed");
    expect(logErrorText(new Error("Zoom HTTP 502; Command failed: ERR student@example.com private-page"))).toBe("Error: Redis command failed");
    expect(logErrorText(new Error("Zoom HTTP 502; COMMAND   FAILED : ERR private-page"))).toBe("Error: Redis command failed");
    expect(logErrorText(Object.assign(new Error("secret value"), { name: "user@example.com" }))).toBe("Error: secret value");
    expect(logErrorText(new Error("student@example.com\nfailed"))).toBe("Error: [email] failed");
    expect(logErrorText(Object.assign(new Error("https://user:password@example.org"), { name: "UrlError" }))).toBe("UrlError: Invalid Redis URL");
    const revoked = Proxy.revocable(new Error("private"), {});
    revoked.revoke();
    expect(logErrorText(revoked.proxy)).toBe("failed");
  });

  it("redacts the actual locked SDK's HTTP command, malformed body and pipeline error forms", async () => {
    const cases = [
      { body: JSON.stringify({ error: "ERR max requests limit exceeded" }), status: 429, pipelined: false, expected: "UpstashError: ERR max requests limit exceeded" },
      { body: "not JSON: student@example.com private-page", status: 500, pipelined: false, expected: "UpstashJSONParseError: Unable to parse response body" },
      { body: JSON.stringify({ error: "ERR student@example.com private-page" }), status: 500, pipelined: false, expected: "UpstashError: Redis command failed" },
      { body: JSON.stringify([{ error: "ERR student@example.com private-page" }]), status: 200, pipelined: true, expected: "UpstashError: Redis command failed" },
      { body: JSON.stringify({ error: "ERR student@example.com private-page" }), status: 200, pipelined: false, expected: "UpstashError: Redis command failed" },
    ];
    try {
      for (const c of cases) {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(c.body, { status: c.status })));
        const redis = new Redis({ url: "https://redis.example.test", token: "synthetic-token", retry: false, enableAutoPipelining: c.pipelined });
        let error: unknown;
        try {
          await redis.set("synthetic-key", { email: "student@example.com", progress: "private-page" });
        } catch (e) {
          error = e;
        }
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/student@example\.com|private-page/);
        expect(logErrorText(error)).toBe(c.expected);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the log lines of a failed save", () => {
  const text = "UpstashError: ERR max requests limit exceeded";

  it("a page marked done", async () => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ offering: "course-a", page: "lesson-1", done: "1" })) form.set(k, v);
    await setPageDoneAction(form);
    expect(lines).toEqual([`[progress] course-a: ${text}`]);
  });

  it("a self-test", async () => {
    expect(await saveSelfTestResultAction({ offering: "course-a", page: "lesson-1", id: "0123456789", score: 4, total: 5 })).toBe(false);
    expect(lines).toEqual([`[selftest] course-a: ${text}`]);
  });

  it("the last page opened", async () => {
    await rememberLastPage("course-a", { offering: {}, lesson: {}, slug: "lesson-1" } as unknown as Parameters<typeof rememberLastPage>[1]);
    for (const fn of state.after) await fn();
    expect(lines).toEqual([`[last-page] course-a: ${text}`]);
  });

  it("student state, in the log and in the alert", () => {
    alertUserState("write", failure());
    expect(lines).toEqual([`[user-state] write failed: ${text}`]);
    expect(JSON.stringify(state.sendAlert.mock.calls)).toContain(text);
    expect(JSON.stringify(state.sendAlert.mock.calls)).not.toMatch(/secret-page|student@example\.com|command was/);
  });
});
