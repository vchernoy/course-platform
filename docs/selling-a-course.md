# Selling a course

There are two ways to take payment for a course:

- **Platform checkout (recommended).** The platform creates a Stripe Checkout for the signed-in buyer, and the Stripe webhook records the enrollment automatically (#21). Nobody edits YAML.
- **Payment link (manual).** Use any https checkout, such as a Stripe Payment Link. After each payment you add the buyer to `students.yaml` by hand. See [below](#payment-link-manual).

Related: [Content layout](./content-layout.md), [Auth and visibility](./auth-and-visibility.md), [Content sources](./content-sources.md).

## Platform checkout

### How it works

1. **The buyer signs in.** On `/p/<course>`, signed-out visitors see **Sign in to enroll**. They create an account or sign in (Clerk verifies the email), then come back to the page.
2. **They pay on Stripe.** **Pay & enroll · $480** creates a Stripe Checkout Session with:
   - the course title and price;
   - the login email (read-only, used for the receipt);
   - the user id, and metadata tagged `source: course-platform`.
   
   Stripe shows the payment methods enabled in the account, for example cards, Apple Pay, Google Pay, Link and Afterpay.
3. **The buyer is let in straight away.** Stripe returns to `/p/<course>/checkout/return`, which confirms with Stripe that the session is paid and belongs to this user and this course. It then sets a signed cookie that lasts 6 hours, so the buyer can open the course immediately. The thank-you page says "You're enrolled". The cookie names the checkout: if it is refunded (the webhook records the refund in the buyer's live state) or an owner closes the buyer's access afterwards, the cookie stops working at once.
4. **The webhook records the enrollment.** `/api/stripe/webhook`:
   - verifies Stripe's signature;
   - ignores any event that is not a paid checkout created by this platform (for example, from other integrations on the same Stripe account);
   - writes one file to the customer's users repository: `config/enrollments/<yyyy-mm>/<checkout id>.yaml`. The file holds the email, name, user id, amount, payment time, and `until` (the payment date plus `access.course`).
   
   A retried event finds the file already there and changes nothing.
5. **The next deploy makes it permanent.** See [Batched deploys](./content-sources.md#batched-deploys-for-enrollments). After that, the record grants access like a `students.yaml` row.
6. **A watchdog checks that it went live.** The route `/api/cron/enrollments-live` ([`lib/enrollment-live-check.ts`](../lib/enrollment-live-check.ts)) lists this month's and last month's folder of `config/enrollments/` in the users repository on GitHub (one read-only call per folder, with the enrollments token) and compares the checkout ids with the records in the live deployment. A record that reached GitHub more than 45 minutes ago (its commit time, looked up only for records missing on the site, so a late webhook retry doesn't count from the payment) that the site still doesn't have means the redeploy workflow or the deploy is failing (or GitHub disabled the scheduled workflow after 60 days without activity). You then get one alert per run ([alerts.md](alerts.md)) with the checkout ids, never emails. Two callers:
   - **Every 15 minutes**, the redeploy workflow calls it as its last step, if this repository has a `CRON_SECRET` Actions secret (Settings → Secrets and variables → Actions) with **the same value as `CRON_SECRET` in Vercel**. It alerts while a stuck payment is 45–75 minutes old, so about twice.
   - **Once a day** (07:15 UTC), the `enrollments-live` Vercel schedule (`vercel.json`): the backstop that still runs when GitHub has disabled the workflow, or without the GitHub secret. It alerts for every payment overdue and paid in the last 48 hours, so about once a day for up to 2 days.

   GitHub lists at most 1,000 entries per folder. At that limit both schedules alert on every run and report `incompleteMonths` even if all visible records are live. Compare those full folders with the deployment. The warning alone does not establish that a payment is missing.

   A run reads at most 20 missing records (this month's first). If more are missing, every run alerts with that count: the deploy pipeline is clearly broken.

   It needs `CRON_SECRET` in Vercel (as the other schedules) and does nothing for folder-backed sources or when the enrollments token isn't set. Each run logs counts as `[enrollments-live]`.

A mistake in `offering.yaml` doesn't hold up a payment: the record is written with the access length that was sold, and the buyer gets the welcome email with the title that was sold. You get an alert, because nobody can open the course until the mistake is corrected.

If the webhook can't write the record (for example, a missing or expired token), it answers 500. Stripe then retries for up to 3 days and shows the failures under the endpoint in the Stripe dashboard.

### Per course

```yaml
# offering.yaml
visibility: public           # or unlisted
enrollment:
  status: open
  amount: 480                # USD (also: eur, gbp, cad, aud via `currency:`)
  # price: "$480 (early bird)"   # optional display text; defaults to "$480"
  note: "Includes recordings for 3 months after you join."
access:
  course: 3 months           # access ends this long after the purchase date; omit for no end date
```

No Stripe product or payment link is needed. To close enrollment, set `status: closed`.

### Lessons forever, recordings for a while

To keep lesson pages open but limit the paid recordings, set `access.recordings` instead of (or as well as) `access.course`:

```yaml
startDate: "2027-02-27"
access:
  recordings: 4 months           # also "90 days", "6 weeks"
  from: start
```

- **Limited videos:** Bunny videos are limited by default; YouTube, Vimeo and Cloudflare are not. Override any video with `limited: true` or `limited: false` in `videos.yaml`.
- **Where the period counts from:**
  - `start`: the course's `startDate`. The same cutoff applies to early and late enrollments. A waitlist can leave the date unset while scheduling. Limited recordings stay closed to students until a date is configured.
  - `end`: the course's `endDate`;
  - `joined`: each student's join day (the payment day for checkouts);
  - `later-of-end-or-joined` (default): early joiners get the period after the course ends, late joiners after they join.
  `end` and the default need `endDate`.
- **Per student**, in `students.yaml`: `joined: 2027-05-20` and/or `recordingsUntil: 2027-10-31`. A manual date wins over the rule, both to extend and to cut. The `start` rule does not require `joined`. Under the default rule, a row without `joined` counts from `endDate`.
- **Precedence:** with several rows or files, the most generous date wins. `until` (the whole course) still caps everything.
- **What students see:** after the date, lessons stay fully open. Where a limited video was, they see "This recording was available until Sep 20, 2027." Open videos keep playing. The dashboard shows "Recordings until …".
- **Enforcement:** no signed Bunny link is issued after the date. Links issued earlier expire within hours (`BUNNY_STREAM_TOKEN_TTL_SECONDS`).
- Owners and editors are never limited.

Example: the course ends 2027-04-26 with `recordings: 4 months`. Someone who joined 2027-02-20 can watch until 2027-08-26; someone who joined 2027-05-20, until 2027-09-20.

### Once per platform (secrets go in Vercel only, never in a repository or chat)

| What | Where |
| --- | --- |
| `STRIPE_SECRET_KEY` | A Stripe **restricted key** with *Checkout Sessions: Write* (which includes reading sessions, used to match refunds), *PaymentIntents: Read* and *Charges: Read* (to find an earlier payment before a second checkout, see [Paying twice](#paying-twice)), and everything else *None*. To pay referral rewards (see [Discounts](./discounts.md#rewards)) also *Refunds: Read* (*Refunds: Write* for cashback), and *Disputes: Read* if the reward of a purchase you won a dispute for should be payable. Use the sandbox key (`rk_test_…`) for testing. |
| `STRIPE_WEBHOOK_SECRET` | The signing secret (`whsec_…`) of the Stripe webhook endpoint `https://<site>/api/stripe/webhook`, listening to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.funds_withdrawn` and `charge.dispute.closed` |
| Users repository | In `config/sources.yaml`, mark the customer's **private** users repo with `enrollments: { tokenEnv: GITHUB_TOKEN_ENROLLMENTS_<CUSTOMER> }`. See [Content sources](./content-sources.md#paid-enrollments). |
| `GITHUB_TOKEN_ENROLLMENTS_<CUSTOMER>` | A fine-grained GitHub token with **Contents: Read and write** on that one repository |

Until all of these are in place, the course page shows "Enrollment opens soon" instead of a payment button.

**Use a private repository for enrollments.** Each record holds the buyer's email and name. Never point `enrollments:` at a public repository, including test repositories, if a real person might buy.

### Discounts and codes

Past-student prices, personal codes, public codes with limits and early-bird prices are configured privately in the users repository: see [Discounts](./discounts.md). The buyer's price is computed on the server; Stripe is charged that amount, and the enrollment record keeps the list price and the discounts used.

### Refunds and changes

- **Refund:** refund the payment in full in Stripe. The webhook (`charge.refunded`) then writes `config/refunds/<yyyy-mm>/<checkout>.yaml` next to the enrollments. From the next deploy (about 15 minutes) that purchase no longer gives access. It stops counting as a use of its discount codes at once (with Redis, see [Use limits and timing](./discounts.md#use-limits-and-timing)).
  - The enrollment file stays, so the history is complete.
  - To give access back, delete the refund file.
  - A **partial** refund keeps access.
  - The buyer's 6-hour post-payment pass, if still valid, ends at once, and so do their personal Zoom links.
  - **Access moved to another email or extended by hand** (Student access on the enrollments page) no longer depends on the payment, so it stays open, after a refund, during a dispute and after a lost one. If it should end too, choose "Close access now" there for that email.
- **Dispute (chargeback):** when a buyer disputes the payment with their bank, and when the bank decides, the owner gets an alert with the amount, the reason and the date to answer by ([alerts.md](alerts.md)). You accept or answer it in the Stripe dashboard; the platform never accepts a dispute, refunds it or sends evidence. Access follows the dispute by itself:
  - **Opened:** access from that payment is paused, for the buyer and the household members on it. Someone with another way in (a second payment, access given by hand, a credit, another household) keeps it. The buyer sees "Access to this course is paused" with your contact address instead of a Pay button; the Students table and the enrollments page show "Payment disputed".
  - **Won:** access comes back by itself, for the household too. Personal Zoom links come back when they next open the lesson; you don't have to approve anyone in Zoom.
  - **Lost:** access stays closed and the payment counts as refunded in full: in the reports, for discount uses and for [referral rewards](./discounts.md#rewards). While a dispute is open its discount uses still count and its referral reward waits.
  - **When:** course pages follow with the next deploy (about 15 minutes), as with a refund. The 6-hour pass and personal Zoom links follow at once.
  - **What counts:** any formal dispute, also of a part of the amount. An inquiry (a question from the bank, no money taken) and a dispute Stripe prevented only send the alert (a prevented one also leaves a "won" file, so that nothing heard late pauses access). With several disputes on one payment, access returns when all of them are won. A refund stays a refund, even if the dispute is won afterwards.
  - **An inquiry that turns into a dispute** pauses access when Stripe takes the money (`charge.dispute.funds_withdrawn`), and you get the "Payment dispute opened" alert then. An ordinary dispute sends that event too, right with `charge.dispute.created`; you still get one alert.
  - **Money taken again after a win** (a new round at the bank): you get the alert "Payment dispute: money withdrawn again". Access stays as decided; it closes if the dispute is then lost.
  - **To let someone in meanwhile,** give them access by hand; it stays whatever the bank decides.
  - **Files:** `config/disputes/<checkout>/<dispute>-open.yaml` and, for each decision, `<dispute>-<won|lost>-<time>.yaml`, next to the refunds, written once and never changed. The latest decision counts, however often it changes: if a lost dispute is overturned later, a new "won" event from Stripe reopens access. If none comes, give access by hand, or delete that dispute's files.
- **Extend access:** add a `students.yaml` row with a later `until`. The most generous access wins.
- **End access early:** change `until` in the record to a past date, or delete the record.

### Answering a dispute

When a buyer tells their bank they don't know the payment or never got the course, Stripe asks for
evidence. The student's **course record** has it on one page:

1. **Admin → course → Students**, find the person and tick them, then **Course record → Open the course record**.
   The table starts with active students only, and a dispute pauses access: under **Status**, choose
   **Payment disputed** (**Refunded** once the dispute is lost). Someone with another way in stays **Active**.
2. Check that it is the disputed payment (amount, date, Checkout session) and read the messages: print only
   what you want the bank to see.
3. **Print or save as PDF**, and attach the file to the dispute in Stripe (Payments → Disputes → the dispute →
   **Submit evidence**), as the log that shows the customer used the product. Put the main facts in the text
   too: when they first and last used the course, how many pages they opened, their self-tests.
4. Stripe takes evidence once per dispute, before the date in the alert.

What the record holds and what counts for less: [course-log.md](course-log.md). It starts at the end of
December 2026, and goes a year after access ends.

### Paying twice

- **Before payment:** "Pay & enroll" first asks Stripe whether this account paid for this course in the last 24 hours (and wasn't refunded in full). If so, there's no second checkout: the buyer sees "You've already paid", and access opens with the next deploy. This covers paying again from another device before the record is deployed. If Stripe can't be asked (for example, the key lacks *PaymentIntents: Read* and *Charges: Read*), checkout goes on as usual and the reason is logged.
  - When testing: after deleting a test record, buy again with another test account, or wait a day.
- **On the admin page:** a buyer (email) with more than one active payment for the course is marked "Paid twice", with a note above the table. Refund the extra payment in Stripe, or give a credit for a later class. Buying again after access ended is a renewal and isn't marked.
- **One record per checkout:** a record file is named after its Stripe checkout and written once, so a repeated Stripe event never adds a second one, and never overwrites a record you corrected by hand. If the same checkout is in two files (say, a copy in another folder), it counts once.
  - A record you deleted comes back if Stripe sends that payment's event again (for example, "Resend" in the Stripe dashboard).

## Payment link (manual)

1. **Create a Payment Link in Stripe** for a product with a one-time price.
   - After payment: *Don't show confirmation page*, then redirect to `https://<site>/p/<slug>/thanks`.
2. **Add the link to `offering.yaml`:**
   ```yaml
   enrollment:
     status: open
     price: "$299"
     paymentUrl: https://buy.stripe.com/...
   ```
3. **For each payment**, add the buyer to `config/students.yaml` in the users repository:
   ```yaml
   - email: buyer@example.com
     offerings:
       - offering: spring-2027
         until: 2027-07-31
   ```
   The buyer signs in with that email, and the course appears on their dashboard after the next deploy.

## Closing enrollment

Set `enrollment.status: closed` (the page then shows "Enrollment closed"), or `waitlist` with a `waitlistUrl` form link. Before dates and a price are announced, use `waitlist` without `waitlistUrl` and without `amount`: the page shows "Enrollment opens soon" with the "notify me" form right below, titled **Get notified when enrollment opens** (when the customer has Kit set up).
