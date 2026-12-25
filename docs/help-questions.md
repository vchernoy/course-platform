# Help page and students' questions

Every course has a **Help & questions** page (`/offerings/<slug>/help`, linked from the course sidebar, from the course's card on the dashboard and from the bottom of each lesson as "Ask the course team"). Signed-in students with access, and the offering's owners and editors, can ask the team a question:

- **Topic**: Technical (sign-in, access, household), Course material, Payment, or Something else.
- **Lesson** (optional): prefilled when opened from a lesson.
- **Message**: plain text, up to 4,000 characters, no links.

The student never types an email: the team's replies show on the Help page, and the student gets a short email at the address they signed in with when one arrives. After sending, the page shows a **✓ Question sent** panel; an error shows in a red box.

The page also has **Join the Telegram group** ([telegram.md](telegram.md)) and **Household members** ([household.md](household.md)), shown to the same people as on the course page ([`lib/student-blocks.ts`](../lib/student-blocks.ts)); a household request sent from here comes back here.

## Where a question goes

1. **Recorded** in the customer's private users source (the `enrollments:` source in `sources.yaml`), never the public repo:
   - `config/questions/<offering>/<yyyy-mm>/<id>.yaml`: the question, with the asker's `email` and the `name` on their account, if it has one ([names next to emails](students-table.md#names-next-to-emails));
   - `config/question-status/<offering>/<id>/<ms>.yaml`: each status change;
   - `config/question-replies/<offering>/<yyyy-mm>/<id>/<time>-<n>.yaml`: each reply in the conversation (below).
   Files are written once and never overwritten. Paths and commit messages hold no email.
2. **Emailed** through Resend (`RESEND_API_KEY`, sender as in [student-emails.md](student-emails.md)) with **reply-to set to the student**, so you answer with "Reply". Without a Resend key the question is still recorded and shows in the inbox. If sending fails, an [alert](alerts.md) goes out.

By default every topic goes to the offering's **owners** (`admins.yaml`). To route topics, add `help:` to `offering.yaml`:

```yaml
help:
  technical: [owner]
  material: [owner, editors]
  payment: [owner]
  other: [owner]
```

Each entry is `owner`, `editors`, or the email of someone listed in `admins.yaml` with access to this offering. Other emails are ignored, so a typo can't send students' questions to a stranger. When nobody matches, the question goes to the customer's reply-to address (`EMAIL_REPLY_TO_<CUSTOMER>`, default `support@activepress.app`).

## Inbox and replies

Owners and editors see **Questions** on the admin page of the offering (`/admin/offerings/<slug>/questions`): new questions first, with topic, lesson, the student's email and date. Mark each one answered or closed, or reopen it. Above the list, the counts (**new · answered · closed · all**) are links that show those items (`?show=`; new by default), one row for Help questions and one for site contact-form messages about the course. The site's **Messages** page has the same row.

Under each question is its conversation and a **Reply** box (owners and editors, the same check as marking it). **Send reply**:

- records the reply (`from: team`, `by:` your admin email, the text, the time) and marks the question **answered**;
- shows it to the student at once on the Help page (with Redis, below), in **Your questions**, as a chat: the student's messages on the right, **Course team** on the left;
- emails the student a **short notification only**: "Reply to your question about (course title)", with a link to `/offerings/<slug>/help#q-<id>`. The reply itself is never in the email: it is read signed in.

Team replies are plain text up to 4,000 characters; links are fine (they become links on the Help page). The page then says whether the reply was sent, saved without an email (no `RESEND_API_KEY`, or sending failed), or not saved (try again). You can also answer by replying to the question's email: with [replies by email](#replies-by-email) set up, that answer lands in the conversation like one sent here; without it, it goes straight to the student and doesn't appear in the conversation.

**The student answers back** under their question (not under a closed one): the same rules as a question (plain text, no links, up to 4,000 characters, counted in the day's 10 questions), only on their own question (checked on the server against their signed-in email). It reopens the question (**new**) and is emailed to the same people as the question (`help:` routing below), reply-to the student, with a link to the conversation in the admin.

Each reply is one file in the users source:

```yaml
id: 20270303T091500123Z-1        # the time it was written, and a number (1-9) within that millisecond
parent: 20270302-0123456789ab-1  # the question's id
scope: spring-2027               # the offering
from: team                       # or student
by: owner@example.com            # team replies only
name: Pat Lee                    # student or visitor replies only, optional: the account's name, or the From line's for a reply by email
message: …
at: 2027-03-03T09:15:00.123Z
via: email                       # only for a reply sent by email (below)
```

### Instant display (Redis)

Files in the users source reach the site with the next deploy (about 15 minutes). With Upstash Redis configured (`KV_REST_API_URL`/`KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`, as for the question limit), every new question, contact message, status change and reply is also copied to Redis **after** it is recorded in the users source, and pages show both merged (no repeats, by id). So a new question appears in **Your questions** right after sending, and replies appear on both sides at once.

- Keys hold slugs only, never an email: `ap:help:q:<offering>`, `ap:help:st:<offering>`, `ap:help:r:<offering>`, `ap:contact:m:<site>`, `ap:contact:st:<site>`, `ap:contact:r:<site>`. Each is a list of the newest 500 items, expiring 45 days after the last write; items older than 45 days are ignored. The items are the same records as the files (so they do hold the asker's and the replying admin's email, like the private users source).
- If recording in the users source fails, nothing goes to Redis and the person sees an error, so Redis never holds something the source lacks.
- Without Redis, or when it fails, everything works as before: new items appear after the next deploy, and the pages say so.
- Deleting a file from the users source doesn't remove its copy in Redis: it keeps showing until it ages out (45 days) or the key is deleted.

## Limits

- Only people who can open the course can ask.
- At most **10 questions a day** per person per course. The limit holds without reading anything first: the day's ids are numbered 1–10 and each file is created only if it doesn't exist.
- A student's replies count against the same 10 a day (with Redis). Without Redis, or when Redis fails, at most 10 files a day in one conversation (one listing of its folder): reply ids are timestamps, so nothing else would bound them.
- Every reply records its status event (answered for a team reply, new for a student reply), even when the status shown looks the same: without Redis that status can be an old snapshot, and the newest event wins.
- No links or attachments.

## Site contact form ("Write to us")

Site pages can have a **Write to us** form (`<ContactForm />`, see [mdx-authoring.md](mdx-authoring.md#contact-form-site-pages)) for visitors who are not enrolled. Its messages are a separate kind from Help questions, so the team can tell them apart:

1. **Recorded** in the same private users source, in their own folders:
   - `config/contact/<site>/<yyyy-mm>/<id>.yaml`: the message, with `site`, `page`, the form's `offering` (if any), the optional `name` (cleaned like [every name](students-table.md#names-next-to-emails); left empty by someone signed in: the name on their account), `email`, `verified` (true when the visitor was signed in, so the email is their verified account address; false when they typed it), `message` and `at`;
   - `config/contact-status/<site>/<id>/<ms>.yaml`: each status change.
   Written once, never overwritten; no email in paths or commit messages.
2. **Emailed** through Resend, like Help questions, to the course team only, with **reply-to set to the visitor**. Submitting the form never sends anything to the address a visitor typed, so the form can't be used to email strangers (only a team member's reply, below, goes there). The email says whether the address was verified.

**Who gets it:** with `<ContactForm offering="<slug>" />`, the people Help routes "Something else" (`other`) questions to for that offering (`help.other` in `offering.yaml`, default the owners). Without `offering`, the site's owners in `admins.yaml`. When nobody matches, the customer's reply-to address. The offering is taken from the page's MDX, not from the visitor: the server accepts a message only for a form that page has.

**Inbox:** owners and editors of the site see **Messages** on the site's admin page (`/admin/sites/<site>/messages`). Messages about a course also show under **From site contact forms** on that course's Questions page, where its owners and editors can mark and answer them too. The team's emails link to the message there for a message about a course (its recipients may have no rights on the site), else to the site's **Messages** page.

**Replies:** under each message is its conversation and a **Reply** box. Under each team reply, **Email it again** sends that reply to the visitor once more (when its email couldn't be sent: Resend down, the day's email budget); nothing new is recorded. The visitor often has no account, so the reply text itself is **emailed to the address on the message** (reply-to the customer's `EMAIL_REPLY_TO_<CUSTOMER>` address), with their message quoted, and the message is marked answered. The admin says so under the box ("Sent by email to …", and whether the address was typed by the visitor and not verified). Replies are stored in `config/contact-replies/<site>/<yyyy-mm>/<id>/<time>-<n>.yaml`, like Help replies, and copied to Redis the same way. This is the only email the platform sends to an address a visitor typed, and only when someone on the team writes it.

**Your messages (#266):** a signed-in person sees their own contact conversations, from every site, at `/dashboard/messages` (linked from the dashboard), and can reply there. They are matched by **every verified address** of the account (an unverified one never counts). A message shows only when its owner already has it or wrote it: it was sent signed in (`verified: true`), or the team has replied at least once (that reply, with the message quoted, was emailed to the address). A message someone typed with another person's address and that nobody answered stays hidden. Shown: the visitor's messages and the replies as **Course team** / **Команда курса** (never which admin), the site and the status; a message sent signed out says the address wasn't confirmed then. The page uses the language of the page each message was sent from. A reply there is the same as a reply by email: the same limits, it reopens the conversation and emails the team; not on a closed one. The server checks the address and the same rule again on every reply (`ownerContactReplyAction`, `lib/my-messages.ts`).

**The form's result:** after sending, the form gives way to a **Message sent** / **Сообщение отправлено** panel (it takes the focus, so screen readers announce it) with the sent text quoted back, the reply address and a **Write another** button. Without JavaScript the page reloads with `?contact=ok` and shows the same panel without the quote. Errors show in a red box by the button (`role="alert"`) and keep what was typed.

**Who may write, and limits:**

- Only from a page the visitor can read now: open (not a draft or scheduled page, even for the team), and not a private or group page they can't open. Checked on the server with the page's own visibility rules.
- Only for a `<ContactForm>` the page really renders: the server reads the page's parsed MDX (the site's own remark/rehype plugins), so forms in code blocks or comments don't count. Only a plain `offering="…"` names a course; an expression such as `offering={"…"}` is dropped when the page renders, so that form has no course.
- Same-origin posts only, bodies up to 64 KB (room for a 4,000-character message urlencoded in any script; a bigger post without JavaScript returns to the page with "too long"); a hidden honeypot field drops bots silently.
- Name up to 100 characters, message up to 4,000, no links.
- The email must be a plain single address (letters, digits and `. _ + -` before the `@`, a normal domain after it): nothing like `a@example.com?bcc=…` that a reply or a `mailto:` link could read as more recipients or headers. Stored messages are checked the same way when read (others are skipped), and admin `mailto:` links, here and for Help questions, are built encoded; an address that isn't plain shows as text without a link.
- **Redis limits** (Upstash), per UTC day, counted before the page is parsed and before any GitHub call or email. Signed-out visitors (a typed, unverified email) and signed-in ones (their verified account email) have **separate allowances**, so anonymous spam can't lock students out:

  | | Signed out | Signed in |
  |---|---|---|
  | per email | 3 | 3 (counted apart from the same address typed by someone signed out) |
  | per IP address (IPv4 whole, IPv6 by its /64) | 5 | — |
  | per site | 30 | 100 |
  | per customer, all its sites together | 50 | 200 |

  Keys hold HMACs of emails and IP addresses, keyed with the server secret the referral signatures use (`REFERRAL_SECRET`, else the Clerk secret key), never the addresses. A refused or failed try is given back.
- **Without Redis** (or without that secret) only signed-in visitors can write; signed-out ones see "Sign in to write to us". When Redis fails, signed-out visitors get "couldn't send"; signed-in ones go on to the stored cap.
- **Stored cap, without Redis:** before writing, the platform counts today's stored messages in the users source (one listing of each site's month folder): at most **130 per site** and **250 per customer** a day, whoever sent them. That is the two Redis allowances added up, so with Redis it never binds. If the folders can't be listed, the message is refused ("couldn't send").
- The per-email limit also holds in the files: ids 1–3 of the day, with a typed address hashed apart from a verified one.
- Logs name only the site, page and message id, never an email, name, IP address or the message.
- No CAPTCHA (Turnstile) yet.

## Replies by email

With this set up, replying to a platform email puts the reply in that conversation on the site, with the same effect as replying there. Without it (the default), every email's reply-to is as described above and nothing changes.

**Which emails.** Each email about one conversation gets its own reply-to address, `reply+<token>@<INBOUND_EMAIL_DOMAIN>`. The visible sender (`EMAIL_FROM_<CUSTOMER>`) stays the same.

| Email | Goes to | Its reply lands as |
|---|---|---|
| A team reply's notification ("Reply to your question about …") | the student | the student's reply |
| A team reply to a contact message | the visitor | the visitor's reply |
| A new Help question, a student's follow-up | the team | the team's reply |
| A new contact message, a visitor's follow-up by email | the team | the team's reply |

**What happens to a reply** (`POST /api/inbound-email`, `lib/inbound-handle.ts`):

1. The webhook must be signed with `RESEND_WEBHOOK_SECRET` (Svix headers, at most 5 minutes old); anything else gets 401 and is never read. Each email is handled once, by Resend's email id. With Redis: a delivery holds `ap:inbound:lease:<id>` for 2 minutes while it works (another delivery meanwhile gets 503 and Resend retries later); `ap:inbound:handled:<id>` is set right after the reply is recorded (with the reply itself) or the email forwarded, so a retry after a crash doesn't do it twice: a recorded reply isn't written again, but the steps after it (the status change, the Redis copy, the emails) run again, each safe to repeat (the status file is create-only and named by the reply's time; every email carries a Resend `Idempotency-Key` from the reply's id, or for a forward from the email's id, so Resend sends it once within 24 hours and the budget counts it once); and only when handling finished is `ap:inbound:seen:<id>` set for 7 days (later deliveries are duplicates). A run killed midway lets go when its lease runs out (the route's `maxDuration` is 60 s).
2. The email's text and headers are read from Resend's Received emails API (the webhook carries only metadata).
3. **Dropped**, without a reply or a forward: auto-replies and bounces (`Auto-Submitted` other than `no`, `Precedence: bulk/junk/list/auto_reply`, `X-Autoreply`, `List-Id`, subjects that start like an auto-reply ("Automatic reply:", "Out of Office:", "Undeliverable:", "Автоответ:"; not with an explicit `Auto-Submitted: no`), `mailer-daemon`/`no-reply` senders), emails from the platform's own sending addresses (every `EMAIL_FROM_<CUSTOMER>`, the default `hello@activepress.app`, `ALERTS_EMAIL_FROM` or `alerts@activepress.app`) or from any address on the inbound domain, subdomains included (loop protection; a customer's team and students writing from other mailboxes on its sending domain are handled normally), and emails to no valid `reply+` address of ours.
4. **The sender is checked.** The From address must pass DMARC, or pass DKIM without failing DMARC (Resend's check on receipt; its DKIM pass means the signature is of the From domain, and many domains have no DMARC policy to pass). The three results are logged (`spf=… dkim=… dmarc=…`), without addresses. The address must be:
   - for an email that went to the student or visitor: the address that asked the question or sent the contact message (and a student must still be able to open the course; a new buyer whose enrollment isn't deployed yet, on a question from the last 24 hours, gets a retryable answer so Resend delivers it again after the deploy);
   - for an email that went to the team: an owner or editor of that course (questions), or someone who may answer that contact message in the admin (the site's owners and editors, or the course's for a message about the course).
5. **The text**: the plain-text part (else the HTML made plain), without the quoted history (Gmail and Apple Mail "On … wrote:", Outlook's "From: … Sent: …" block and "-----Original Message-----", `>` lines) and without the signature (after a `-- ` line; a trailing "Sent from my iPhone"). Then the site's rules: up to 4,000 characters; no links from students and visitors (links in a signature below `-- ` are removed with it); a student's or visitor's replies count in the day's 10 (with Redis; else at most 10 files a day in the conversation); not on a closed question or message. Attachments aren't saved: the reply says "(attachments not saved)" (inline images, as in signatures, are ignored).
6. **Recorded** like a reply on the site, with `via: email` and, for a student or visitor, the display name of the From line as `name` (one line, up to 100 characters; only a label, never used to tell who wrote) (shown as **by email** in the admin and on the Help page): a student's or visitor's reply reopens the conversation (**new**) and emails the team; a team reply marks it **answered** and sends the student the usual notification, or the visitor the reply itself. The admin's own address is never in an email to a student or visitor (they see the customer's sender and the conversation's reply address).

Anything that fails 4 or 5, or whose conversation is gone, is **not added**: it is forwarded to the customer's reply-to mailbox (`EMAIL_REPLY_TO_<CUSTOMER>`), with a line saying why ("from an unexpected sender", "contains links", …) and reply-to the original sender, at most 30 forwards a day per customer (Redis `ap:inbound:fwd:<customer>:<day>`; without Redis, per server). A conversation not deployed yet and not in Redis is read from the users source itself, so a reply to a brand-new question isn't refused. If a team member's answer by email to a contact message is recorded but the email to the visitor can't be sent, the webhook doesn't retry (that would record it twice): the admin who wrote it gets an email saying so, with a link to the message, where **Email it again** sends it. If that read, recording or the forward fails (GitHub or Resend unreachable), the webhook answers 5xx and Resend sends it again later (a failed forward doesn't count against the 30).

**Daily email budget** ([student-emails.md](student-emails.md), `lib/email-budget.ts`): each received email is counted once, apart from the sent ones (Resend counts both toward the quota; a retried or repeated event isn't counted again). Received emails hold back the team's emails and reminders near the limit, never an essential email. Replies sent to students and visitors are **essential**, the team's emails **low** (skipped first, the reply is still recorded), forwards of refused replies **normal**. A forward skipped for the budget answers 503, so Resend sends the event again later (Resend keeps retrying for a while, then gives up: the email then stays only in Resend's dashboard).

**The token** is 36 lowercase letters and digits: the conversation (question or contact, its id, a short hash of the offering or site) and who it went to (student or team), signed with an HMAC keyed by the server secret the referral signatures use (`REFERRAL_SECRET`, else the Clerk secret key). It holds no email and can't be made up or changed; changing that secret makes earlier reply addresses invalid (their replies are dropped). Tokens don't expire.

### Setup

1. **Receiving in Resend** (every plan includes it; each received email counts toward the monthly quota). Either:
   - use the account's `<id>.resend.app` address (Resend, **Emails → Receiving**, the three dots, **Receiving address**): no DNS needed; or
   - receive on a subdomain of your domain, e.g. `in.activepress.app`: in **Domains**, add (or open) the domain, turn on **Receiving**, and add the **MX** record it shows to your DNS. Use a subdomain when the root domain already has MX records (a real mailbox), so they don't conflict.
2. **Webhook**: Resend, **Webhooks → Add Webhook**, endpoint `https://<your site>/api/inbound-email`, event `email.received`. Copy its signing secret (`whsec_…`).
3. **Vercel env** (Production): `INBOUND_EMAIL_DOMAIN` (the receiving domain, e.g. `in.activepress.app` or `<id>.resend.app`) and `RESEND_WEBHOOK_SECRET` (the `whsec_…` secret). `RESEND_API_KEY` and `REFERRAL_SECRET` (or the Clerk key) must be set too. Redeploy.
4. Test: ask a question on a course's Help page, reply to the team's email, and check that it appears under the question within seconds (with Redis; else after the next deploy).

All four variables are needed; with any one missing, reply-to addresses stay as before and `/api/inbound-email` answers 404. The route isn't behind sign-in (`proxy.ts` protects pages only); the signature is its only key. Without Redis, a webhook Resend sends twice to two servers could be recorded twice (each server remembers the ids it saw).

Not in v1: a "show full email" view of the original in the admin (the full email stays in Resend's dashboard, under **Receiving**), saving attachments, and a notice to senders whose email wasn't added.
