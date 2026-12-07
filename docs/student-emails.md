# Emails to students

| Email | Sent by | When |
|---|---|---|
| Payment receipt | **Stripe** | Right after paying. Turn it on in Stripe → **Settings → Customer emails → Successful payments** (separately in Sandbox and in live mode). |
| **You're enrolled** (welcome) | The platform, through [Resend](https://resend.com) | Once, right after the payment is recorded; also after a free enrollment with a credit, an approved household member, and access an owner gives by hand (Admin → Enrollments → Student access, "Send the welcome email", ticked by default) |
| **Live session reminder** ("Tomorrow: …", or "Today: …" for an evening session) | The platform, through Resend, if the offering opts in | The day before each live session |
| Class news, anything else | You, in **Kit** (tag `student: <offering>`) | When you send them ([email-list.md](email-list.md)) |

## The welcome email

It has:
- your own words from `content/offerings/<slug>/welcome.txt`, if there is one (any language; blank
  lines separate paragraphs);
- "You're enrolled in <course>", the link to the course and how to sign in (the same email, or Google);
- the next live session: date and time in PT, MT, CT and ET, with a pointer to the course page for the
  Zoom link and **Add to calendar** (no Zoom link in the email itself: emails get forwarded);
- when access ends, if it does;
- "Questions? Just reply to this email."

When an owner gives access by hand, the email also says access opens within about 15 minutes (the
next deploy). After a move to another email it goes to the new email. Untick the box when you only
extend someone's access. People added by hand are not added to Kit: they never agreed to the list.

Setup: the same Resend account and verified `activepress.app` domain as for alerts
([alerts.md](alerts.md#email-resend)), `RESEND_API_KEY` in Vercel. Optional, per customer (`VCHERNOY`
for invest4every1):

- `EMAIL_FROM_VCHERNOY`, e.g. `invest4every1 <hello@activepress.app>` (default
  `ActivePress <hello@activepress.app>`);
- `EMAIL_REPLY_TO_VCHERNOY`, where replies go (default `support@activepress.app`, which Cloudflare
  forwards to you).

Without `RESEND_API_KEY` nothing is sent; buyers still get Stripe's receipt and the thanks page.

## Reminders the day before a live session

Off by default. Turn them on per offering in `offering.yaml`:

```yaml
liveReminders: true
```

Every day at 16:00 UTC (8 or 9 AM Pacific) the platform emails each enrolled student about every
`live:` session of that offering that starts 12–36 hours later, so each session gets one reminder,
the day before. The email has the date, the times in PT/MT/CT/ET, the topics and the link to the lesson
page, where students sign in for the Zoom link (it's never in the email). One email per person; QA and
sample addresses (example.com, .test) are skipped; drafts are skipped.
Running the job again the same day is safe: Resend skips everyone who already got that exact email
(one idempotency key per email, kept 24 h) and sends to people who enrolled since.
Emails go out one at a time (Resend's rate limit), about 100 a minute, so one run covers up to about
450 emails across that day's sessions. If a run hits that limit, the rest are not sent and you get
an alert with the count. That's far above the class sizes here; bigger classes would need a queue.

Setup, once, in Vercel (Production):
- `RESEND_API_KEY`, as for the welcome email;
- `CRON_SECRET`: any long random string (e.g. from a password manager). Vercel Schedules send it with each
  run; without it the job does nothing. The schedule is in `vercel.json` (`schedules`, 16:00 UTC).

If sending fails, you get an alert ([alerts.md](alerts.md)). Vercel → project → **Schedules** →
`session-reminders` shows the runs, and **Run Schedule** runs it by hand.
