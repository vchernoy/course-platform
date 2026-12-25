/**
 * What people see after sending: the contact form's "Message sent" panel and error box, the Help
 * page's conversations and reply results, and the admin's reply box and results.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QuestionWithStatus } from "@/lib/questions";
import type { Reply } from "@/lib/replies";

const nav = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.query) }));

import { ContactMessageList } from "@/components/admin/ContactMessageList";
import type { ContactWithStatus } from "@/lib/contact";
import { ReplyThread } from "@/components/admin/ReplyThread";
import { QuestionThread } from "@/components/help/QuestionThread";
import { ContactFormClient } from "@/components/site/ContactFormClient";
import { ContactThreadOwner } from "@/components/messages/ContactThreadOwner";
import { StatusFilter } from "@/components/admin/StatusFilter";

const action = async () => undefined;
const QID = "20270302-0123456789ab-1";
const question = (over: Partial<QuestionWithStatus> = {}): QuestionWithStatus => ({
  id: QID,
  offering: "course",
  topic: "material",
  email: "pat@example.com",
  message: "Why is <it> negative?",
  at: "2027-03-02T10:00:00.000Z",
  status: "answered",
  ...over,
});
const team: Reply = { id: "20270303T091500123Z-1", parent: QID, scope: "course", from: "team", by: "owner@example.com", message: "See https://example.com/l2 please.", at: "2027-03-03T09:15:00.123Z" };
const student: Reply = { id: "20270303T101500000Z-1", parent: QID, scope: "course", from: "student", message: "Thanks, but www.x and https://evil.example", at: "2027-03-03T10:15:00.000Z" };

beforeEach(() => {
  nav.query = "";
});

describe("contact form result", () => {
  const form = (lang: "en" | "ru" = "en", email?: string) => renderToStaticMarkup(<ContactFormClient site="promo" page="index" lang={lang} email={email} />);

  it("?contact=ok (no JavaScript): a Message sent panel instead of the form, with Write another", () => {
    nav.query = "contact=ok";
    const out = form("en", "student@example.com");
    expect(out).toContain('role="status"');
    expect(out).toContain('data-contact-state="ok"');
    expect(out).toContain("Message sent");
    expect(out).toContain("student@example.com");
    expect(out).toContain('href="?#contact"');
    expect(out).toContain("Write another");
    expect(out).not.toContain("<form");
    expect(out).not.toContain("data-contact-sent-quote"); // the text isn't known without JavaScript
    const ru = form("ru");
    expect(ru).toContain("Сообщение отправлено");
    expect(ru).toContain("Написать ещё");
    expect(ru).toContain("Мы ответим по email.");
  });

  it("an error is a red alert box by the button, and the form stays", () => {
    nav.query = "contact=limit";
    const out = form();
    expect(out).toContain('role="alert"');
    expect(out).toContain("today&#x27;s limit");
    expect(out).toContain("<form");
    expect(out.indexOf('role="alert"')).toBeLessThan(out.indexOf('type="submit"'));
  });

  it("no state, no box", () => {
    const out = form();
    expect(out).not.toContain('role="alert"');
    expect(out).not.toContain('role="status"');
  });
});

describe("the student's conversation on the Help page", () => {
  const html = (q: QuestionWithStatus, replies: Reply[], result?: Parameters<typeof QuestionThread>[0]["result"]) =>
    renderToStaticMarkup(<QuestionThread question={q} replies={replies} action={action} result={result} />);

  it("their messages on the right, the course team's on the left, with the anchor the email links to", () => {
    const out = html(question(), [team, student]); // oldest first, as mergeReplies hands them
    expect(out).toContain(`id="q-${QID}"`);
    const order = [...out.matchAll(/data-from="(\w+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["student", "team", "student"]);
    expect(out).toContain("Course team");
    expect(out).not.toContain("owner@example.com"); // who on the team isn't shown to students
    expect(out).toContain("justify-end");
    expect(out).toContain("Why is &lt;it&gt; negative?");
    // Team links are links; a student's aren't.
    expect(out).toContain('href="https://example.com/l2"');
    expect(out).not.toContain('href="https://evil.example"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).toContain("data-student-reply");
    expect(out).toContain(`name="id" value="${QID}"`);
  });

  it("no reply box on a closed question", () => {
    const out = html(question({ status: "closed" }), [team]);
    expect(out).not.toContain("data-student-reply");
    expect(out).toContain("This question is closed");
  });

  it("the outcome of a reply: a status on success, an alert otherwise", () => {
    expect(html(question(), [], "ok")).toMatch(/role="status"[^>]*data-replied="ok"/);
    expect(html(question(), [], "ok")).toContain("✓ Reply sent");
    const err = html(question(), [], "links");
    expect(err).toMatch(/role="alert"[^>]*data-replied="links"/);
    expect(err).toContain("leave links out");
  });
});

describe("the admin's reply box", () => {
  const html = (kind: "question" | "contact", result?: Parameters<typeof ReplyThread>[0]["result"]) =>
    renderToStaticMarkup(
      <ReplyThread kind={kind} replies={[team, student]} action={action} hidden={{ offering: "course", id: QID }} note="Sent by email to visitor@example.com" result={result} to="visitor@example.com" />
    );

  it("shows the conversation with who on the team wrote, and the reply form", () => {
    const out = html("question");
    expect(out).toContain("Team (owner@example.com)");
    expect(out).toContain("Student");
    expect(out).toContain("Send reply");
    expect(out).toContain('name="offering" value="course"');
    expect(out).toContain('maxLength="4000"');
  });

  it("results are visible: sent, saved without email, errors", () => {
    expect(html("contact", "sent")).toContain("Reply sent by email to visitor@example.com.");
    expect(html("question", "sent")).toContain("short email with a link");
    expect(html("question", "sent")).toMatch(/role="status"/);
    expect(html("question", "unsent")).toMatch(/role="alert"/);
    expect(html("contact", "error")).toContain("it wasn&#x27;t saved");
  });
});

describe("names in the admin (#400)", () => {
  const html = (replies: Reply[], kind: "question" | "contact" = "question") => renderToStaticMarkup(<ReplyThread kind={kind} replies={replies} action={action} hidden={{}} note="" />);

  it("a reply shows the account's name; one from an email's From line says so, escaped", () => {
    expect(html([{ ...student, name: "Pat Lee" }])).toContain("Student (Pat Lee)");
    expect(html([{ ...student, name: "<b>Pat", via: "email" }], "contact")).toContain("Visitor (“&lt;b&gt;Pat” in the email)");
    expect(html([student])).toContain(">Student</span>");
  });

  it("a contact message: the known name for a signed-in sender; signed out, only the typed one, marked", () => {
    const names = new Map([["ann@example.com", "Ann Lee"]]);
    const msg = (over: Partial<ContactWithStatus>): ContactWithStatus => ({ id: QID, site: "promo", page: "index", email: "ann@example.com", verified: true, message: "Hi", at: question().at, status: "new", ...over });
    const row = (over: Partial<ContactWithStatus>) => renderToStaticMarkup(<ContactMessageList messages={[msg(over)]} names={names} />);
    expect(row({})).toContain("Ann Lee · ");
    expect(row({ name: "Annie" })).toContain("Ann Lee · ");
    expect(row({ email: "kim@example.com", name: "Kim" })).toContain("Kim · ");
    const typed = row({ verified: false, name: "Mallory" });
    expect(typed).toContain("Mallory · ");
    expect(typed).toContain("(name and email typed by the visitor, not verified)");
    expect(typed).not.toContain("Ann Lee");
    expect(row({ verified: false })).not.toContain("Ann Lee");
  });
});

describe("replies by email", () => {
  it("are marked 'by email' on both sides; site replies aren't", () => {
    const viaEmail: Reply = { ...student, id: "20270303T111500000Z-1", message: "Thanks", via: "email" };
    const help = renderToStaticMarkup(<QuestionThread question={question()} replies={[team, viaEmail]} action={action} />);
    expect(help.match(/data-via="email"/g)).toHaveLength(1);
    expect(help).toContain("by email");
    const admin = renderToStaticMarkup(<ReplyThread kind="question" replies={[team, viaEmail]} action={action} hidden={{ offering: "course", id: QID }} note="" />);
    expect(admin.match(/data-via="email"/g)).toHaveLength(1);
    const none = renderToStaticMarkup(<ReplyThread kind="question" replies={[team, student]} action={action} hidden={{ offering: "course", id: QID }} note="" />);
    expect(none).not.toContain("data-via");
  });
});

describe("Email it again", () => {
  it("under each team reply of a contact message, when the page passes the action; never on Help questions", () => {
    const resend = async () => undefined;
    const contact = renderToStaticMarkup(<ReplyThread kind="contact" replies={[team, student]} action={action} resend={resend} hidden={{ site: "promo", id: QID }} note="" />);
    expect(contact.match(/data-resend-reply=/g)).toHaveLength(1);
    expect(contact).toContain(`data-resend-reply="${team.id}"`);
    expect(contact).toContain(`name="reply" value="${team.id}"`);
    expect(contact).toContain("Email it again");
    const question = renderToStaticMarkup(<ReplyThread kind="question" replies={[team, student]} action={action} resend={resend} hidden={{ offering: "course", id: QID }} note="" />);
    expect(question).not.toContain("data-resend-reply");
  });
});

describe("Your messages: a contact conversation for its owner (#266)", () => {
  const thread = (status: "new" | "answered" | "closed" = "answered", verified = false) => ({
    message: { id: QID, site: "promo", page: "pricing", email: "visitor@example.com", verified, message: "Сколько <стоит>?", at: "2027-03-02T10:00:00.000Z", status },
    replies: [{ id: "20270302T120000000Z-1", parent: QID, scope: "promo", from: "team" as const, by: "owner@example.com", message: "См. https://example.com/p", at: "2027-03-02T12:00:00.000Z", via: "email" as const }],
  });
  const render = (t = thread(), result?: "ok" | "closed") =>
    renderToStaticMarkup(<ContactThreadOwner thread={t} lang="ru" siteTitle="Инвестиции" pageHref="/s/promo/pricing" action={action} result={result} />);

  it("shows the conversation in the page's language, the team as a whole, never the admin's address", () => {
    const html = render();
    expect(html).toContain('id="m-promo-' + QID + '"');
    expect(html).toContain("Команда курса");
    expect(html).toContain("Сколько &lt;стоит&gt;?");
    expect(html).toContain('href="https://example.com/p"');
    expect(html).toContain("по email");
    expect(html).toContain("data-unverified");
    expect(html).not.toContain("owner@example.com");
    expect(html).not.toContain("visitor@example.com");
    expect(html).toContain('name="site" value="promo"');
  });

  it("no unverified note for a message sent signed in; no reply box on a closed one", () => {
    expect(render(thread("answered", true))).not.toContain("data-unverified");
    const closed = render(thread("closed"));
    expect(closed).not.toContain("<form");
    expect(closed).toContain("Переписка закрыта");
  });

  it("shows the result of the last reply", () => {
    expect(render(thread(), "ok")).toContain("Ответ отправлен");
  });
});

describe("admin inbox status filter", () => {
  it("makes every count a link to its list, the current one marked and not a link", () => {
    const html = renderToStaticMarkup(
      <StatusFilter label="Site contact forms" counts={{ new: 0, answered: 3, closed: 1 }} show="new" href={(v) => (v === "new" ? "/x" : `/x?show=${v}`)} />
    );
    expect(html).toContain('aria-label="Site contact forms: filter by status"');
    expect(html).toContain('<span aria-current="page"');
    expect(html).toContain('data-show="answered" href="/x?show=answered">3 answered</a>');
    expect(html).toContain('href="/x?show=closed"');
    expect(html).toContain('data-show="all" href="/x?show=all">4 all</a>');
    expect(html).not.toContain('href="/x"');
  });
});
