# Alerts: hear about problems before students do

| What breaks | Who tells you | Setup |
|---|---|---|
| A payment went through but the enrollment wasn't recorded (or a refund wasn't) | The platform (`lib/alerts.ts`), on every failed attempt of Stripe's webhook. "Payment recorded, follow-up step failed" (or "Refund recorded, …"): the record is written, only a later step still has to succeed | Slack and/or email, below |
| Somebody paid for a course that can't be opened, because its `offering.yaml` has a mistake. The payment is recorded and the buyer gets the welcome email | The platform, once for each payment. The mistake itself has an alert of its own, once per deploy (below) | Slack and/or email, below |
| A buyer disputed a card payment with their bank, or the bank decided (won, lost), or it only asked a question (an inquiry) | The platform, for payments made through its checkout. The alert also says what happened to access: paused while a dispute is open, given back when it is won, closed when it is lost, unchanged for an inquiry until it turns into a dispute, with its own alert; and unchanged when the money is taken again after a win, until that is decided ([selling-a-course.md](selling-a-course.md#refunds-and-changes)). "Payment dispute: access not updated" means a step failed and Stripe sends the event again. If no channel accepts the alert, Stripe sends the event again | Slack and/or email, below, plus the events `charge.dispute.created`, `charge.dispute.funds_withdrawn` and `charge.dispute.closed` on the Stripe webhook ([go-live.md](go-live.md#2-stripe-live-mode)) |
| A paid enrollment was recorded but isn't live 45 minutes later (redeploy workflow or deploy broken) | The platform (`/api/cron/enrollments-live`, [selling-a-course.md](selling-a-course.md)): daily from a Vercel schedule, and every 15 minutes from the redeploy workflow | Slack and/or email, below, plus `CRON_SECRET` in Vercel. For the 15-minute checks, also add the same value as a GitHub Actions secret `CRON_SECRET` in this repository; without it only the daily check runs |
| Student state in Redis can't be read or saved, or its daily backup to the users repository failed ([user-state.md](user-state.md)). Also when the job can't read who has access, so it can't tell when course logs are to be deleted: they are kept meanwhile ([course-log.md](course-log.md#when-it-is-deleted)) | The platform: when it happens (at most once an hour per kind on a server), and from the daily `/api/cron/user-state-backup` | Slack and/or email, below, plus `CRON_SECRET` in Vercel for the backup |
| A daily copy of student state is much smaller than an earlier one still kept: Redis may have lost data ([user-state.md](user-state.md#daily-backup)). The last good copy is still there; restore it before it is dropped. Course logs that were due to be deleted don't count | The platform, from the daily backup, once a day until the size recovers or that copy is dropped (at most 30 days) | Slack and/or email, below, plus `CRON_SECRET` in Vercel |
| A course got 100 or more discount codes that don't work in one clock hour ([discounts.md](discounts.md)). Nobody is blocked | The platform, at most once an hour over all courses, for the first one that gets there; the others are in the server log (`[discounts]`) | Slack and/or email, below, plus Upstash Redis |
| A course's sales page is missing or its site is broken ([content-sources.md](content-sources.md)). Enrollments still go live | The platform, once per deploy until it is fixed | Slack and/or email, below |
| A course or site can't be opened: its `offering.yaml` or `site.yaml` has a mistake, such as [an unknown key](content-layout.md#unknown-keys), or a site's `index` page or a page in its navigation has no file. The alert has the first one with its message. Enrollments still go live | The platform, once per deploy until it is fixed | Slack and/or email, below |
| A customer is frozen at the last good build, or a new customer is left out of the site: a source can't be fetched, a config file has a mistake, or a course or site name is another customer's ([content-sources.md](content-sources.md)). New students, enrollments and lessons of that customer don't go live | The platform, once per deploy until it is fixed | Slack and/or email, below |
| A deploy failed (a content change or code didn't go live) | Vercel | Vercel → **Account Settings → Notifications** → turn on **Deployment Failed** (email and/or the Vercel mobile app). For Slack: install the **Vercel** app in Slack and subscribe the channel to the project's production deployments |
| A GitHub Actions run failed (content sync, Kit import) | GitHub | On by default: GitHub emails whoever started or last changed the workflow. Check github.com → **Settings → Notifications → Actions** |

Without any channel the platform still logs the alert (Vercel → project → **Logs**, search `[alert]`).
Stripe keeps retrying a failed webhook for up to 3 days, so you get one alert per attempt until it
succeeds or you fix the cause. What to do: [go-live.md](go-live.md) has the checks; the alert names
the Stripe event and checkout ids to look up in the Stripe dashboard.

Alerts never contain a student's email: they carry Stripe ids, the offering and the error, and
anything that looks like an email address is masked.

## Slack

1. In Slack, create a channel, e.g. `#activepress-alerts`.
2. Go to **api.slack.com/apps → Create New App → From scratch** (any name, your workspace) →
   **Incoming Webhooks** → turn on → **Add New Webhook to Workspace** → pick the channel.
3. Copy the webhook URL (`https://hooks.slack.com/services/…`) straight into **Vercel → Settings →
   Environment Variables** as `ALERTS_SLACK_WEBHOOK_URL` (Production; Preview too if you want alerts
   from test payments, marked "(preview)"). Redeploy.

The URL is a secret: anyone who has it can post to the channel.

## Email (Resend)

[Resend](https://resend.com) sends email from the platform (free up to 3,000 emails a month). The same
key also sends students the welcome email ([student-emails.md](student-emails.md)).

1. Sign up at resend.com → **Domains → Add Domain** → `activepress.app`.
2. Add the DNS records Resend shows in **Cloudflare** (DNS only, not proxied). They sit on
   `send.activepress.app` and `resend._domainkey`, so they don't touch Email Routing (privacy@,
   support@). Wait until Resend shows the domain as **Verified**.
3. **API Keys → Create API Key** (permission: Sending access). Put it in Vercel as `RESEND_API_KEY`.
4. In Vercel also set `ALERTS_EMAIL_TO` (your address; several separated by commas). Optional:
   `ALERTS_EMAIL_FROM`, default `ActivePress alerts <alerts@activepress.app>`. Redeploy.

## Checking it works

Open **/admin** (as an owner of an offering). The **Alerts** box says which channels are set up;
**Send a test alert** sends one to each of them and says which accepted it.
