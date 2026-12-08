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
- Same-origin posts only; a hidden honeypot field drops bots silently.
- Name up to 100 characters, message up to 4,000, no links.
- With Upstash Redis: per UTC day, at most **3 messages per email**, **5 per IP address**, and **50 per site** from everyone together. Counted before any GitHub call or email; keys hold hashes, not addresses. Without Redis (or while it fails) only signed-in visitors can write; the 3-a-day per email still holds in the write-once files (ids 1–3 of the day).
- Logs name only the site, page and message id, never an email, name, IP address or the message.
