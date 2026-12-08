# Help page and students' questions

Every course has a **Help & questions** page (`/offerings/<slug>/help`, linked from the course sidebar and from the bottom of each lesson as "Ask the course team"). Signed-in students with access, and the offering's owners and editors, can ask the team a question:

- **Topic**: Technical (sign-in, access, household), Course material, Payment, or Something else.
- **Lesson** (optional): prefilled when opened from a lesson.
- **Message**: plain text, up to 4,000 characters, no links.

The student never types an email: replies go to the address they signed in with.

## Where a question goes

1. **Recorded** in the customer's private users source (the `enrollments:` source in `sources.yaml`), never the public repo:
   - `config/questions/<offering>/<yyyy-mm>/<id>.yaml`: the question;
   - `config/question-status/<offering>/<id>/<ms>.yaml`: each status change.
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

## Inbox

Owners and editors see **Questions** on the admin page of the offering (`/admin/offerings/<slug>/questions`): new questions first, with topic, lesson, the student's email and date. Mark each one answered or closed, or reopen it. Students see their own questions and status on the Help page.

New questions and status changes appear after the next deploy (about 15 minutes), like enrollment records.

## Limits

- Only people who can open the course can ask.
- At most **10 questions a day** per person per course. The limit holds without reading anything first: the day's ids are numbered 1–10 and each file is created only if it doesn't exist.
- No links or attachments.

## Site contact form ("Write to us")

Site pages can have a **Write to us** form (`<ContactForm />`, see [mdx-authoring.md](mdx-authoring.md#contact-form-site-pages)) for visitors who are not enrolled. Its messages are a separate kind from Help questions, so the team can tell them apart:

1. **Recorded** in the same private users source, in their own folders:
   - `config/contact/<site>/<yyyy-mm>/<id>.yaml`: the message, with `site`, `page`, the form's `offering` (if any), the optional `name`, `email`, `verified` (true when the visitor was signed in, so the email is their verified account address; false when they typed it), `message` and `at`;
   - `config/contact-status/<site>/<id>/<ms>.yaml`: each status change.
   Written once, never overwritten; no email in paths or commit messages.
2. **Emailed** through Resend, like Help questions, to the course team only, with **reply-to set to the visitor**. Nothing is ever sent to the address a visitor typed, so the form can't be used to email strangers. The email says whether the address was verified.

**Who gets it:** with `<ContactForm offering="<slug>" />`, the people Help routes "Something else" (`other`) questions to for that offering (`help.other` in `offering.yaml`, default the owners). Without `offering`, the site's owners in `admins.yaml`. When nobody matches, the customer's reply-to address. The offering is taken from the page's MDX, not from the visitor: the server accepts a message only for a form that page has.

**Inbox:** owners and editors of the site see **Messages** on the site's admin page (`/admin/sites/<site>/messages`). Messages about a course also show under **From site contact forms** on that course's Questions page, where its owners and editors can mark them too.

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
