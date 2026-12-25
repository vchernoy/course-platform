# Go-live checklist

## Domains

The platform is **ActivePress** at `https://activepress.app` (DNS in Cloudflare, records **DNS only**, served by Vercel). `activepress.net`, `activepress.dev` and the `www` variants are added in Vercel as **308 redirects** to `activepress.app` (add each one separately, without "Include apex and www variants"). The old `course-platform.vchernoy.xyz` still serves the site until Stripe and Clerk use the new address; then it becomes a 308 redirect too.

Steps for the owner to take the site from test mode (Clerk development keys, Stripe sandbox) to real students and real payments. Keys go into **Vercel → Project → Settings → Environment Variables (Production)** only. Never put them in a repository, an issue or a chat. After changing variables, redeploy: Vercel → Deployments → ⋯ → Redeploy.

## 1. Clerk (sign-in) production instance

1. Clerk dashboard: create the **production** instance for the app.
2. Add the domain `activepress.app` and the DNS records Clerk shows in Cloudflare (zone activepress.app), **DNS only** (grey cloud). Wait until Clerk shows them as verified.
3. Turn on the sign-in methods you want (email code or link, Google, …), the same as in development.
   - Optional: ask for a name at sign-up. In the user settings, turn on **First and last name** and mark it required. The platform keeps that name next to the email ([names next to emails](students-table.md#names-next-to-emails)). Without this, people who sign up with an email code have no name.
4. Vercel (Production):
   - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` = `pk_live_…`
   - `CLERK_SECRET_KEY` = `sk_live_…`
5. Redeploy, then sign up with a fresh email. Production users are separate from development users, so everyone signs up again (enrollments match by **email**, so nothing is lost).
6. Check that admins (`config/admins.yaml`) sign in with the same emails listed there.

## 2. Stripe live mode

1. Stripe dashboard: finish account activation (business details, bank account) so live payments are allowed.
2. **Restricted key** (Developers → API keys → Create restricted key), live mode:
   - *Checkout Sessions*: **Write**. Write includes reading sessions, which refunds need to find the purchase.
   - *Payment Intents*: **Read** and *Charges*: **Read**. Before a second checkout, the site asks Stripe whether this account already paid for the course in the last day ([Paying twice](selling-a-course.md#paying-twice)). Without them that check is skipped.
   - To pay referral rewards ([Discounts](discounts.md#rewards)): also *Refunds*: **Read**, or **Write** to pay them as cashback. Optional: *Disputes*: **Read**, to pay the reward of a purchase that was disputed and won; without it such a reward isn't paid.
   - Everything else: **None**.
   - The sandbox key needs the same permissions. You can edit a key's permissions later without rolling it.
3. **Webhook** (Developers → Webhooks → Add endpoint), live mode:
   - URL: `https://activepress.app/api/stripe/webhook`
   - Stripe does **not** follow redirects. An endpoint on the old `course-platform.vchernoy.xyz` stops receiving events once that address redirects, so add the new endpoint (and its secret) first, check a test payment, and only then turn on the redirect.
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.funds_withdrawn`, `charge.dispute.closed`
   - An endpoint made before the three `charge.dispute.…` events were listed here needs them added by hand: Stripe → Developers → Webhooks → the endpoint → edit its events. With them, access is paused while a card payment is disputed and given back if you win, and you get an alert each time ([selling-a-course.md](selling-a-course.md#refunds-and-changes)). All three are needed: without `charge.dispute.closed` a won dispute would never give access back, and without `charge.dispute.funds_withdrawn` an inquiry that turns into a dispute may pause nothing. Until they are added, only Stripe itself tells you about disputes, and access stays open.
4. Vercel (Production):
   - `STRIPE_SECRET_KEY` = the live restricted key (`rk_live_…`)
   - `STRIPE_WEBHOOK_SECRET` = the live endpoint's signing secret (`whsec_…`)
   - `GITHUB_TOKEN_ENROLLMENTS_VCHERNOY` = a fine-grained GitHub token with **Contents: Read and write** on `vchernoy/investing-users` only (the name is `enrollments.tokenEnv` in [`config/sources.yaml`](../config/sources.yaml)). The webhook writes each paid enrollment there. Without it the course page shows "Enrollment opens soon" instead of the pay button ([selling a course](selling-a-course.md#once-per-platform-secrets-go-in-vercel-only-never-in-a-repository-or-chat)).
5. Redeploy.
6. Alerts: set up Slack and/or email ([alerts.md](alerts.md)) and press **Send a test alert** on /admin,
   so a payment that can't be recorded reaches you right away, not days later from Stripe.

Keep the sandbox keys for Preview deployments if you want to keep testing there.

## 3. The course

Before the course itself, check that these are set (each once per platform):

- Vercel (Production):
  - `GITHUB_TOKEN_VCHERNOY_USERS` = the read-only token (**Contents: Read-only**) for the private users and courses repositories; the name is `tokenEnv` in [`config/sources.yaml`](../config/sources.yaml). Without it the build can't read students, enrollments or lessons ([content sources](content-sources.md)).
  - `RESEND_API_KEY`: welcome emails, the reminders the day before a live session, question notices and alert emails ([student emails](student-emails.md), [alerts](alerts.md)). Without it nothing is emailed.
  - `INBOUND_EMAIL_DOMAIN` and `RESEND_WEBHOOK_SECRET` (optional): replies by email land in the conversation on the site ([help-questions.md](help-questions.md#replies-by-email)). Without them replies go to the customer's reply-to mailbox, as before.
  - `CRON_SECRET`: any long random string. Vercel Cron sends it to the daily jobs in [`vercel.json`](../vercel.json) (session reminders, Telegram cleanup, the check that paid enrollments went live, the student state backup); without it they do nothing.
- GitHub, this repository → Settings → Secrets and variables → Actions, for the scheduled redeploy ([`.github/workflows/redeploy-on-source-change.yml`](../.github/workflows/redeploy-on-source-change.yml); [batched deploys](content-sources.md#batched-deploys-enrollments-students-content)):
  - `VERCEL_DEPLOY_HOOK` (secret): a Vercel deploy hook for branch `main`;
  - `SOURCES_READ_TOKEN` (secret): a read-only token for the private source repositories;
  - `SITE_URL` (variable, optional): defaults to `https://activepress.app`.

  Without them, new enrollments, refunds and content changes in the other repositories don't reach the site until someone redeploys by hand.

The full list of variables is in [`.env.example`](../.env.example).

In `vchernoy/investing-courses`, `content/offerings/investing-basics-next/offering.yaml`:

- `visibility: public` when you want it listed on the home page and on everyone's dashboard. `unlisted` keeps it link-only, shown to admins with a mark.
- `enrollment.amount` (and `access.course`) as you want to sell it.
- Lesson dates: `opensAt:` per lesson, or `draft: true` until a lesson is ready ([Content layout](./content-layout.md#draft-and-scheduled-pages)).
- Live sessions: a `live:` block per lesson (`at` with an offset, `duration`, `topics`, `zoom`). Without it there is no calendar, no "Next live session" banner and no Zoom block. Add `liveReminders: true` for the reminder emails the day before ([student emails](./student-emails.md#reminders-the-day-before-a-live-session)).
- The sales site `content/sites/investing-for-beginners/site.yaml`: `visibility: public` if it should be listed.

Changes go live with the next deploy (the scheduled check runs every 15 minutes).

## 4. One real purchase, then a refund

1. Sign in with your own account, open `/p/investing-basics-next`, and pay with a real card (use a discount code or a small test offering if you prefer).
2. Check:
   - you land in the course right away;
   - `config/enrollments/<yyyy-mm>/cs_live_….yaml` appears in `vchernoy/investing-users`;
   - **Admin → the offering → Enrollments and payments** shows the payment.
3. Refund it in full in Stripe (Payments → the payment → Refund). Check:
   - `config/refunds/<yyyy-mm>/cs_live_….yaml` appears;
   - after the next deploy (about 15 minutes), access is gone and the Enrollments page shows **Refunded**.
4. Stripe → Webhooks → the endpoint should show the events delivered with status 200.

## 5. Discounts (optional)

Turn on the past-student discount in `vchernoy/investing-users/config/discounts.yaml` (uncomment `xl-alumni-half`, set its end date) ([Discounts](./discounts.md)).

## 6. Retire XL

When the new site has worked for a full purchase cycle: stop selling on XL, and link students from XL to the new course page.

## Site analytics (optional)

Page views, referrers and countries come from **Vercel Web Analytics** (no cookies, no personal data). Turn it on in Vercel: the project → **Analytics** → **Enable**. The site loads it only on the production deployment ([`lib/web-analytics.ts`](../lib/web-analytics.ts)). Admin, sign-in, sign-up and API pages are never sent, and URLs keep only `code` and `utm_*` parameters. Set `WEB_ANALYTICS=off` to stop loading it.
