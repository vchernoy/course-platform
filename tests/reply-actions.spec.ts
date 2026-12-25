/**
 * Replies (lib/reply-actions.ts): who may answer what, that a reply is in the users source before it
 * is copied to Redis (never only in Redis), and what each email holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { questionId } from "@/lib/questions";

const QID = questionId("pat@example.com", "2027-03-02T10:00:00.000Z", 1);
const CID = questionId("unverified:visitor@example.com", "2027-03-02T10:00:00.000Z", 1);

const state = vi.hoisted(() => ({
  email: undefined as string | undefined,
  /** Every verified address of the signed-in account (getCurrentUserEmails). */
  emails: [] as string[],
  /** The name on the signed-in account. */
  name: undefined as string | undefined,
  canView: true,
  writable: true,
  writeThrows: false,
  throttle: "ok" as "ok" | "limit" | "unavailable",
  sendResult: "sent" as "sent" | "failed" | "disabled" | "skipped-budget",
  /** The priority each email was sent with (lib/email-budget.ts); undefined = the default, "low". */
  priorities: [] as (string | undefined)[],
  questions: [] as Record<string, unknown>[],
  contacts: [] as Record<string, unknown>[],
  contactReplies: new Map<string, Record<string, unknown>[]>(),
  log: [] as string[],
  replies: [] as Record<string, unknown>[],
  statuses: [] as Record<string, unknown>[],
  mails: [] as { to: readonly string[]; replyTo: string; subject: string; text: string; html: string }[],
  released: 0,
  storedToday: 0,
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email, getCurrentPerson: async () => ({ email: state.email, emails: state.emails, name: state.name }), canViewOffering: async () => state.canView }));
vi.mock("@/lib/admin-auth", () => ({
  canAdminMutateOffering: (e: string | undefined, slug: string) => (e === "course-owner@example.com" && slug === "course") || (e === "other-owner@example.com" && slug === "other"),
  canAdminMutateSite: (e: string | undefined, site: string) => e === "site-editor@example.com" && site === "promo",
}));
vi.mock("@/lib/content-roots", () => ({
  customerOfOffering: (s: string) => (s === "course" || s === "other" ? "acme" : null),
  customerOfSite: (s: string) => (s === "promo" ? "acme" : null),
}));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => state.writable,
  countFilesWithPrefix: async () => state.storedToday,
  writeReply: async (_c: string, kind: string, r: Record<string, unknown>) => {
    if (state.writeThrows) throw new Error("GitHub refused the record (HTTP 500)");
    const reply = { ...r, id: "20270303T091500123Z-1" };
    state.log.push(`write ${kind}`);
    state.replies.push(reply);
    return reply;
  },
  writeQuestionStatus: async (_c: string, e: Record<string, unknown>) => void state.statuses.push(e),
  writeContactStatus: async (_c: string, e: Record<string, unknown>) => void state.statuses.push(e),
}));
vi.mock("@/lib/live-store", () => ({ pushLive: async (list: string) => (state.log.push(`live ${list}`), true), liveStore: () => null }));
vi.mock("@/lib/threads", () => ({ questionsNow: async () => state.questions, contactMessagesNow: async () => state.contacts, contactRepliesNow: async () => state.contactReplies }));
vi.mock("@/lib/offerings", () => ({ loadOffering: (s: string) => ({ slug: s, title: "Investing Basics", help: undefined }) }));
vi.mock("@/lib/sites", () => ({ loadSite: () => ({ title: "Promo site" }) }));
vi.mock("@/lib/admins", async (orig) => ({
  ...(await orig<typeof import("@/lib/admins")>()),
  loadAdminsForCustomer: () => ({ admins: [{ email: "course-owner@example.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course" } }] }] }),
}));
vi.mock("@/lib/question-email", () => ({
  sendQuestionEmail: async (_c: string, mail: (typeof state.mails)[number], opts?: { priority?: string }) => (
    state.mails.push(mail), state.priorities.push(opts?.priority), state.sendResult
  ),
  fallbackRecipient: () => "support@example.com",
}));
vi.mock("@/lib/question-throttle", () => ({
  questionThrottleState: async () => state.throttle,
  releaseQuestionThrottle: async () => void state.released++,
}));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), sendAlert: async () => undefined }));
vi.mock("@/lib/request-origin", () => ({ requestOrigin: async () => "https://site.example" }));
vi.mock("@/lib/welcome-email", () => ({ welcomeSender: () => ({ from: "Team <hello@example.com>", replyTo: "Support <support@example.com>" }) }));

import { ownerContactReplyAction, replyToContactAction, replyToQuestionAction, resendContactReplyAction, studentReplyAction } from "@/lib/reply-actions";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const run = (p: Promise<void>) => p.then(() => "returned", (e: Error) => e.message);

beforeEach(() => {
  Object.assign(state, {
    email: undefined,
    emails: [],
    name: undefined,
    contactReplies: new Map(),
    canView: true,
    writable: true,
    writeThrows: false,
    throttle: "ok",
    sendResult: "sent",
    questions: [{ id: QID, offering: "course", topic: "material", email: "Pat@Example.com", message: "Why?", at: "2027-03-02T10:00:00.000Z", status: "new" }],
    contacts: [{ id: CID, site: "promo", page: "index", offering: "course", name: "Sam", email: "visitor@example.com", verified: false, message: "Is it <online>?", at: "2027-03-02T10:00:00.000Z", status: "new" }],
    log: [],
    replies: [],
    statuses: [],
    mails: [],
    priorities: [],
    released: 0,
    storedToday: 0,
  });
});

describe("team reply on a Help question", () => {
  const reply = (message = "See https://example.com/lesson-2") => run(replyToQuestionAction(form({ offering: "course", id: QID, message })));

  it("refuses anyone who may not change the course, and writes nothing", async () => {
    for (const email of [undefined, "pat@example.com", "other-owner@example.com", "site-editor@example.com"]) {
      state.email = email;
      expect(await reply()).toBe("REDIRECT /admin");
    }
    expect(state.log).toEqual([]);
    expect(state.mails).toEqual([]);
  });

  it("records it, then copies it to Redis, marks it answered and emails the student only a link", async () => {
    state.email = "course-owner@example.com";
    expect(await reply()).toBe(`REDIRECT /admin/offerings/course/questions?reply=sent&to=${QID}#q-${QID}`);
    expect(state.log).toEqual(["write question", "live help:r", "live help:st"]);
    expect(state.replies[0]).toMatchObject({ parent: QID, scope: "course", from: "team", by: "course-owner@example.com", message: "See https://example.com/lesson-2" });
    expect(state.statuses[0]).toMatchObject({ id: QID, status: "answered", by: "course-owner@example.com" });
    const mail = state.mails[0]!;
    expect(mail.to).toEqual(["Pat@Example.com"]);
    expect(mail.replyTo).toBe("Support <support@example.com>");
    expect(mail.subject).toBe("Reply to your question about Investing Basics");
    expect(mail.text).toContain(`https://site.example/offerings/course/help#q-${QID}`);
    // An email to the student: essential in the daily email budget.
    expect(state.priorities).toEqual(["essential"]);
    expect(mail.text + mail.html).not.toContain("lesson-2");
  });

  it("a failed write keeps nothing in Redis and sends nothing", async () => {
    state.email = "course-owner@example.com";
    state.writeThrows = true;
    expect(await reply()).toContain("reply=error");
    expect(state.log).toEqual([]);
    expect(state.mails).toEqual([]);
  });

  it("empty, too long, unknown id, and a failed email are told apart", async () => {
    state.email = "course-owner@example.com";
    expect(await reply("  ")).toContain("reply=empty");
    expect(await reply("x".repeat(4001))).toContain("reply=long");
    state.questions = [];
    expect(await reply()).toContain("reply=missing");
    expect(await run(replyToQuestionAction(form({ offering: "course", id: "../x", message: "hi" })))).toBe("REDIRECT /admin/offerings/course/questions");
    expect(state.log).toEqual([]);
    state.questions = [{ id: QID, offering: "course", topic: "material", email: "pat@example.com", message: "Why?", at: "2027-03-02T10:00:00.000Z", status: "answered" }];
    state.sendResult = "failed";
    expect(await reply()).toContain("reply=unsent");
    // Recorded again even when the shown status is already "answered": it may be a stale snapshot.
    expect(state.log).toEqual(["write question", "live help:r", "live help:st"]);
  });
});

describe("team reply on a contact message", () => {
  const reply = (fields: Record<string, string> = {}) => run(replyToContactAction(form({ site: "promo", id: CID, message: "Yes, it's <b>online</b>", ...fields })));

  it("the site's team, or the course's team for a message about their course; nobody else", async () => {
    state.email = "other-owner@example.com";
    expect(await reply({ offering: "other" })).toBe("REDIRECT /admin");
    state.email = "course-owner@example.com";
    expect(await reply()).toBe("REDIRECT /admin"); // not from the course's page
    state.contacts = [{ ...state.contacts[0], offering: undefined }];
    expect(await reply({ offering: "course" })).toBe("REDIRECT /admin"); // not about this course
    expect(state.log).toEqual([]);
    state.email = "site-editor@example.com";
    expect(await reply()).toBe(`REDIRECT /admin/sites/promo/messages?reply=sent&to=${CID}#c-${CID}`);
  });

  it("emails the reply itself to the visitor, reply-to the support address", async () => {
    state.email = "course-owner@example.com";
    expect(await reply({ offering: "course" })).toBe(`REDIRECT /admin/offerings/course/questions?reply=sent&to=${CID}#c-${CID}`);
    expect(state.log).toEqual(["write contact", "live contact:r", "live contact:st"]);
    const mail = state.mails[0]!;
    expect(mail.to).toEqual(["visitor@example.com"]);
    expect(mail.replyTo).toBe("Support <support@example.com>");
    expect(mail.text).toContain("Yes, it's <b>online</b>");
    expect(mail.html).toContain("Yes, it&#39;s &lt;b&gt;online&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>online");
    expect(state.priorities).toEqual(["essential"]);
  });

  it("an email skipped for the daily email budget shows as not emailed", async () => {
    state.email = "course-owner@example.com";
    state.sendResult = "skipped-budget";
    expect(await reply({ offering: "course" })).toBe(`REDIRECT /admin/offerings/course/questions?reply=unsent&to=${CID}#c-${CID}`);
  });
});

describe("a student's reply on the Help page", () => {
  const reply = (message = "Still stuck on step 2", id = QID) => run(studentReplyAction(form({ offering: "course", id, message })));
  const back = (s: string) => `REDIRECT /offerings/course/help?replied=${s}&q=${QID}#q-${QID}`;

  it("only on their own question, checked on the server", async () => {
    state.email = undefined;
    expect(await reply()).toBe("REDIRECT /offerings/course");
    state.email = "sam@example.com";
    expect(await reply()).toBe(back("missing"));
    state.email = "pat@example.com";
    state.canView = false;
    expect(await reply()).toBe("REDIRECT /offerings/course");
    expect(state.log).toEqual([]);
  });

  it("keeps the name on the account with the reply; the team's email names the asker", async () => {
    Object.assign(state, { email: "pat@example.com", name: "Pat Lee", questions: [{ ...state.questions[0], name: "Pat <Lee>" }] });
    expect(await reply()).toBe(back("ok"));
    expect(state.replies[0]).toMatchObject({ from: "student", name: "Pat Lee" });
    expect(state.mails[0]!.text).toContain("From: Pat <Lee> <Pat@Example.com>");
    expect(state.mails[0]!.html).toContain("Pat &lt;Lee&gt; &lt;Pat@Example.com&gt;");
  });

  it("records it, reopens the question and emails the team with reply-to the student", async () => {
    state.email = "pat@example.com";
    state.questions = [{ ...state.questions[0], status: "answered" }];
    expect(await reply()).toBe(back("ok"));
    expect(state.log).toEqual(["write question", "live help:r", "live help:st"]);
    // Shown as "new" (maybe a stale snapshot): the reopening is still recorded.
    state.log = [];
    state.questions = [{ ...state.questions[0], status: "new" }];
    expect(await reply()).toBe(back("ok"));
    expect(state.log).toEqual(["write question", "live help:r", "live help:st"]);
    expect(state.replies[0]).toEqual({ parent: QID, scope: "course", from: "student", message: "Still stuck on step 2", at: expect.any(String), id: "20270303T091500123Z-1" });
    expect(state.statuses[0]).toMatchObject({ status: "new", by: "student" });
    const mail = state.mails[0]!;
    expect(mail.to).toEqual(["course-owner@example.com"]);
    expect(mail.replyTo).toBe("pat@example.com");
    expect(mail.text).toContain(`/admin/offerings/course/questions?show=all#q-${QID}`);
    // A team notification: the default priority ("low").
    expect(state.priorities.every((p) => p === undefined)).toBe(true);
  });

  it("question rules: no links, the day's limit, not on a closed question; a failed write is given back", async () => {
    state.email = "pat@example.com";
    expect(await reply("see https://evil.example")).toBe(back("links"));
    state.throttle = "limit";
    expect(await reply()).toBe(back("limit"));
    // Redis missing or failing: the stored cap of the conversation applies.
    state.throttle = "unavailable";
    state.storedToday = 10;
    expect(await reply()).toBe(back("limit"));
    state.storedToday = 9;
    state.questions = [{ ...state.questions[0], status: "closed" }];
    expect(await reply()).toBe(back("closed"));
    state.throttle = "ok";
    state.storedToday = 10; // with Redis counting, the files aren't listed
    expect(await reply()).toBe(back("closed"));
    expect(state.log).toEqual([]);
    state.questions = [{ ...state.questions[0], status: "new" }];
    state.writeThrows = true;
    expect(await reply()).toBe(back("error"));
    expect(state.released).toBe(1);
    expect(state.log).toEqual([]);
    expect(state.mails).toEqual([]);
  });
});

describe("with replies by email set up (lib/inbound-email.ts)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const on = () => {
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "in.example.com");
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "whsec_dGVzdA==");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("REFERRAL_SECRET", "test-secret");
  };
  const THREAD = /^reply\+[a-z2-7]{36}@in\.example\.com$/;

  it("each email replies to its conversation instead of a person's mailbox; the From stays", async () => {
    on();
    state.email = "course-owner@example.com";
    await run(replyToQuestionAction(form({ offering: "course", id: QID, message: "Hi" })));
    await run(replyToContactAction(form({ site: "promo", id: CID, message: "Hi", offering: "course" })));
    state.email = "pat@example.com";
    await run(studentReplyAction(form({ offering: "course", id: QID, message: "Thanks" })));
    expect(state.mails).toHaveLength(3);
    for (const mail of state.mails) expect(mail.replyTo).toMatch(THREAD);
    // The student's notification and the team's follow-up have different addresses (who may answer).
    expect(state.mails[0]!.replyTo).not.toBe(state.mails[2]!.replyTo);
  });

  it("without the full setup, Reply-To is as before", async () => {
    on();
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    state.email = "pat@example.com";
    await run(studentReplyAction(form({ offering: "course", id: QID, message: "Thanks" })));
    expect(state.mails[0]!.replyTo).toBe("pat@example.com");
  });
});

describe("Email it again (a team reply on a contact message)", () => {
  const TEAM_REPLY = { id: "20270303T091500123Z-1", parent: CID, scope: "promo", from: "team", by: "site-editor@example.com", message: "Yes, from $100.", at: "2027-03-03T09:15:00.123Z" };
  const STUDENT_REPLY = { id: "20270303T101500000Z-1", parent: CID, scope: "promo", from: "student", message: "And the price?", at: "2027-03-03T10:15:00.000Z" };
  const resend = (reply: string, fields: Record<string, string> = {}) => run(resendContactReplyAction(form({ site: "promo", id: CID, reply, ...fields })));
  beforeEach(() => {
    state.contactReplies = new Map([[`promo/${CID}`, [TEAM_REPLY, STUDENT_REPLY]]]);
  });

  it("emails the recorded reply to the visitor again (essential), recording nothing", async () => {
    state.email = "site-editor@example.com";
    expect(await resend(TEAM_REPLY.id)).toBe(`REDIRECT /admin/sites/promo/messages?reply=sent&to=${CID}#c-${CID}`);
    expect(state.log).toEqual([]);
    expect(state.statuses).toEqual([]);
    const mail = state.mails[0]!;
    expect(mail.to).toEqual(["visitor@example.com"]);
    expect(mail.text).toContain("Yes, from $100.");
    expect(state.priorities).toEqual(["essential"]);
    state.sendResult = "failed";
    expect(await resend(TEAM_REPLY.id)).toContain("reply=unsent");
  });

  it("only for those who may answer, and only a team reply of that conversation", async () => {
    state.email = "other-owner@example.com";
    expect(await resend(TEAM_REPLY.id)).toBe("REDIRECT /admin");
    state.email = "site-editor@example.com";
    expect(await resend(STUDENT_REPLY.id)).toContain("reply=missing");
    expect(await resend("20990101T000000000Z-1")).toContain("reply=missing");
    expect(await resend("../x")).toContain("reply=missing");
    expect(state.mails).toEqual([]);
  });
});

describe("the owner of the address replies on Your messages (#266)", () => {
  const TEAM = { id: "20270302T120000000Z-1", parent: CID, scope: "promo", from: "team", by: "site-editor@example.com", message: "Yes, online.", at: "2027-03-02T12:00:00.000Z" };
  const reply = (fields: Record<string, string> = {}) => run(ownerContactReplyAction(form({ site: "promo", id: CID, message: "Thanks! And the price?", ...fields })));
  const answered = () => void state.contactReplies.set(`promo/${CID}`, [TEAM]);
  const back = (s: string) => `REDIRECT /dashboard/messages?replied=${s}&m=promo.${CID}#m-promo-${CID}`;

  it("sends a signed-out person to sign in, and writes nothing", async () => {
    expect(await reply()).toBe("REDIRECT /sign-in?redirect_url=/dashboard/messages");
    expect(state.log).toEqual([]);
  });

  it("keeps the name on the account with the reply", async () => {
    Object.assign(state, { emails: ["visitor@example.com"], name: "Sam Ray" });
    answered();
    expect(await reply()).toBe(back("ok"));
    expect(state.replies[0]).toMatchObject({ from: "student", name: "Sam Ray" });
  });

  it("records it like a reply by email: reopens the conversation and emails the team, reply-to the visitor", async () => {
    state.emails = ["other@example.com", "visitor@example.com"];
    answered();
    expect(await reply()).toBe(back("ok"));
    expect(state.replies[0]).toMatchObject({ parent: CID, scope: "promo", from: "student", message: "Thanks! And the price?" });
    expect(state.replies[0]).not.toHaveProperty("via");
    expect(state.statuses[0]).toMatchObject({ id: CID, status: "new", by: "visitor" });
    expect(state.mails[0]!.to).toEqual(["course-owner@example.com"]);
  });

  it("hides a typed message the team never answered: it was never sent to that address", async () => {
    state.emails = ["visitor@example.com"];
    expect(await reply()).toBe(back("missing"));
    expect(state.log).toEqual([]);
  });

  it("shows a message sent signed in even before a reply", async () => {
    state.emails = ["visitor@example.com"];
    state.contacts = [{ ...state.contacts[0], verified: true }];
    expect(await reply()).toBe(back("ok"));
  });

  it("refuses someone else's message, a closed one, and an empty or linked reply", async () => {
    answered();
    state.emails = ["someone@example.com"];
    expect(await reply()).toBe(back("missing"));
    state.emails = ["visitor@example.com"];
    state.contacts = [{ ...state.contacts[0], status: "closed" }];
    expect(await reply()).toBe(back("closed"));
    state.contacts = [{ ...state.contacts[0], status: "new" }];
    expect(await reply({ message: "  " })).toBe(back("empty"));
    expect(await reply({ message: "see https://spam.example" })).toBe(back("links"));
    expect(state.log).toEqual([]);
  });

  it("rejects a bad site or id before reading anything", async () => {
    state.emails = ["visitor@example.com"];
    expect(await reply({ site: "../x" })).toBe("REDIRECT /dashboard/messages");
    expect(await reply({ id: "nope" })).toBe("REDIRECT /dashboard/messages");
  });
});
