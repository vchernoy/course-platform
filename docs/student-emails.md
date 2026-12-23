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

## Daily email budget (Resend Free: 100 a day)

Resend Free allows **100 emails a day**. Each To/CC/BCC recipient counts as one email, and received
(inbound) emails count too. Over the limit Resend refuses the email; nothing is queued. So every email
the platform sends (welcome, reminders, Help and contact notifications and replies, email alerts) goes
through one counter (`lib/email-budget.ts`) that keeps the last emails of the day for what matters most.
Received emails have a counter of their own: anyone can send them, so they never hold back an essential email.

The day is assumed to be the **UTC** day (00:00–24:00 UTC), as Resend's dashboard shows it.

| Priority | Emails | Sent while today's emails (this one included) stay within |
|---|---|---|
| essential | welcome email (payment, credit, household, access given by hand); replies to students and visitors (reply notification, contact reply); the budget alert itself | the limit (100), counting **sent** emails only |
| normal | live session reminders to students | limit − 10 (90), sent and received together |
| low | team notifications (new Help question, student follow-up, new contact message), other email alerts, anything else | the warn level (80), sent and received together |

With the defaults: below 80 everything goes; from 80 to 89 low-priority emails are skipped; from 90
to 99 only essential ones go; at 100 sent nothing more is sent (Resend would refuse). On a day with
many received emails the platform still tries essential ones, but Resend counts both together and may
refuse; only a paid plan (no daily limit) avoids that. An email to several
people goes only if all of them fit. A skipped email is logged with counts only (no addresses) and
the data is still stored: Help questions and contact messages are in the admin inbox as always (no
"not emailed" alert for each skip: those skips are expected), a reply shows "not emailed", reminders
not sent are counted in the run's log.

Alerts (Slack and email, [alerts.md](alerts.md)), once each per day: when sent and received emails reach the warn
level ("Resend: N of L emails sent today (UTC). Low-priority emails (team notifications) are now
skipped; upgrade Resend to Pro to lift the daily limit.", with both numbers when some were received),
and when the sent emails reach the limit or Resend
answers that the daily quota is used up (HTTP 429). After such an answer every email is skipped for
the rest of the UTC day. Admin home shows "Emails today (UTC): N sent and M received, of L in total",
amber from the warn level.

The count is kept in Upstash Redis (the same `KV_REST_API_URL` / `KV_REST_API_TOKEN` as referral
stats), key `ap:mail:<yyyymmdd>`, counting only emails Resend accepted; received ones are in
`ap:mail:<yyyymmdd>:in`. Keys expire after 3 days.
Without Redis, or while Redis fails, each server instance counts on its own (best effort: Vercel runs
several, so it under-counts); a Redis error never stops an email. One email waits at most 1.5 seconds
in total for Redis, then it is sent and counted on that instance only.
A rerun of the reminders job doesn't use the budget twice: a send whose idempotency key Resend
already accepted (remembered 26 h, hashed, in `ap:mail:idem:*`) is a replay, not a new email, so it
is neither counted nor skipped, and the rerun still reaches people not sent yet.

| Variable | Default | |
|---|---|---|
| `RESEND_DAILY_LIMIT` | `100` | Emails a day. `0` or `none`: no limit (e.g. on Resend Pro); nothing is skipped, the count is still shown. |
| `RESEND_WARN_AT` | `80` (80% of the limit) | From this count low-priority emails are skipped and the owner is alerted. |

To lift the limit, upgrade Resend to Pro and set `RESEND_DAILY_LIMIT=none`.
