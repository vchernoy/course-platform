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
