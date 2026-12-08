# Help page and students' questions

Every course has a **Help & questions** page (`/offerings/<slug>/help`, linked from the course sidebar and from the bottom of each lesson as "Ask the course team"). Signed-in students with access, and the offering's owners and editors, can ask the team a question:

- **Topic**: Technical (sign-in, access, household), Course material, Payment, or Something else.
- **Lesson** (optional): prefilled when opened from a lesson.
- **Message**: plain text, up to 4,000 characters, no links.

The student never types an email: the team's replies show on the Help page, and the student gets a short email at the address they signed in with when one arrives. After sending, the page shows a **✓ Question sent** panel; an error shows in a red box.

## Where a question goes

1. **Recorded** in the customer's private users source (the `enrollments:` source in `sources.yaml`), never the public repo:
   - `config/questions/<offering>/<yyyy-mm>/<id>.yaml`: the question;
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

Owners and editors see **Questions** on the admin page of the offering (`/admin/offerings/<slug>/questions`): new questions first, with topic, lesson, the student's email and date. Mark each one answered or closed, or reopen it.

Under each question is its conversation and a **Reply** box (owners and editors, the same check as marking it). **Send reply**:

- records the reply (`from: team`, `by:` your admin email, the text, the time) and marks the question **answered**;
- shows it to the student at once on the Help page (with Redis, below), in **Your questions**, as a chat: the student's messages on the right, **Course team** on the left;
- emails the student a **short notification only**: "Reply to your question about (course title)", with a link to `/offerings/<slug>/help#q-<id>`. The reply itself is never in the email: it is read signed in.

Team replies are plain text up to 4,000 characters; links are fine (they become links on the Help page). The page then says whether the reply was sent, saved without an email (no `RESEND_API_KEY`, or sending failed), or not saved (try again). You can still answer by replying to the question's email; such answers don't appear in the conversation.

**The student answers back** under their question (not under a closed one): the same rules as a question (plain text, no links, up to 4,000 characters, counted in the day's 10 questions), only on their own question (checked on the server against their signed-in email). It reopens the question (**new**) and is emailed to the same people as the question (`help:` routing below), reply-to the student, with a link to the conversation in the admin.

Each reply is one file in the users source:

```yaml
id: 20270303T091500123Z-1        # the time it was written, and a number (1-9) within that millisecond
parent: 20270302-0123456789ab-1  # the question's id
scope: spring-2027               # the offering
from: team                       # or student
by: owner@example.com            # team replies only
message: …
at: 2027-03-03T09:15:00.123Z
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
   - `config/contact/<site>/<yyyy-mm>/<id>.yaml`: the message, with `site`, `page`, the form's `offering` (if any), the optional `name`, `email`, `verified` (true when the visitor was signed in, so the email is their verified account address; false when they typed it), `message` and `at`;
   - `config/contact-status/<site>/<id>/<ms>.yaml`: each status change.
   Written once, never overwritten; no email in paths or commit messages.
2. **Emailed** through Resend, like Help questions, to the course team only, with **reply-to set to the visitor**. Submitting the form never sends anything to the address a visitor typed, so the form can't be used to email strangers (only a team member's reply, below, goes there). The email says whether the address was verified.

**Who gets it:** with `<ContactForm offering="<slug>" />`, the people Help routes "Something else" (`other`) questions to for that offering (`help.other` in `offering.yaml`, default the owners). Without `offering`, the site's owners in `admins.yaml`. When nobody matches, the customer's reply-to address. The offering is taken from the page's MDX, not from the visitor: the server accepts a message only for a form that page has.

**Inbox:** owners and editors of the site see **Messages** on the site's admin page (`/admin/sites/<site>/messages`). Messages about a course also show under **From site contact forms** on that course's Questions page, where its owners and editors can mark and answer them too.

**Replies:** under each message is its conversation and a **Reply** box. The visitor often has no account, so there is no page for them: the reply text itself is **emailed to the address on the message** (reply-to the customer's `EMAIL_REPLY_TO_<CUSTOMER>` address), with their message quoted, and the message is marked answered. The admin says so under the box ("Sent by email to …", and whether the address was typed by the visitor and not verified). Replies are stored in `config/contact-replies/<site>/<yyyy-mm>/<id>/<time>-<n>.yaml`, like Help replies, and copied to Redis the same way. This is the only email the platform sends to an address a visitor typed, and only when someone on the team writes it.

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
