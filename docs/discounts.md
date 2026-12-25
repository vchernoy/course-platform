# Discounts and discount codes

Discounts live in a **private** repository of the customer, next to the students: `config/discounts.yaml` in the users repo (for vchernoy: `vchernoy/investing-users`). Any source of the customer may have one; they are combined. Nothing in this file is published:

- A visitor who is not signed in sees only the list price and "your price is shown after you sign in".
- A signed-in buyer sees **their own** price on `/p/<course>`: the discounts that apply to them, and the codes they typed. They never see other people's discounts, other codes, groups, or limits.
- The price is computed on the server again when they click **Pay & enroll**, so a page or form can't change it.

Changes go live with the next deploy, which the scheduled redeploy check starts within about 15 minutes of a merge ([Content sources](./content-sources.md#batched-deploys-enrollments-students-content)).

## The file

```yaml
# config/discounts.yaml (users repository, PRIVATE)

groups:
  # Anyone who ever took one of these courses (students.yaml or a paid record, expired access included),
  # plus extra emails, plus emails from a file under config/.
  past-students:
    offerings: [investing-basics-2026-05, roth-ira-webinar-2026-04]
    emails: [friend@example.com]
    file: groups/xl-past-students.yaml   # a list of emails, or of mappings with email:

limits:            # optional; apply to the total of all discounts on one purchase
  maxPercent: 70   # never more than 70% off
  maxAmount: 300   # never more than $300 off
  minPrice: 1      # never below $1 (the default; Stripe can't charge less than $0.50)

discounts:
  # 1. Automatic, for a group: past students pay half, for any course, until the end of 2027.
  - id: past-students-half
    label: Past student          # what the buyer sees next to the price
    percent: 50
    who: { group: past-students }
    until: 2027-12-31

  # 2. A code for one person only: works only when they are signed in with this email.
  - id: anna-referral
    label: Friend of Anna
    code: ANNA-FRIEND
    amount: 20
    who: { email: anna.friend@example.com }

  # 3. A code anyone can use: at most 30 uses, valid for 2 days from Dec 1, only for one course.
  - id: winter-sale
    label: Winter sale
    code: WINTER10
    percent: 10
    offerings: [investing-basics-next]
    from: "2026-12-01T00:00:00-08:00"
    validFor: 2 days
    maxUses: 30

  # 4. Automatic for everyone: early-bird price until a date.
  - id: early-bird
    label: Early bird
    amount: 80
    offerings: [investing-basics-next]
    until: 2027-01-15
```

## Fields

Each discount:

| Field | Meaning |
|-------|---------|
| `id` | Required. Lowercase letters, digits, `-`. Stored in each enrollment that used it; don't rename it after use. |
| `label` | Shown to the buyer, e.g. "Past student". Defaults to the id. |
| `percent` / `amount` | Percent off the list price, and/or a fixed amount off in the course's currency (`20` = $20). At least one is required. |
| `code` | If set, the buyer must type it (case-insensitive, 4–64 letters, digits, `-`, `_`). Without `code`, the discount applies automatically to everyone in `who`. |
| `who` | `everyone` (default), or `{ email: … }`, `{ emails: [...] }`, `{ group: … }`, `{ groups: [...] }`. Lists combine: anyone listed or in a group. |
| `offerings` | `all` (default: every course of this customer, future ones included) or a list of course slugs. |
| `from`, `until` | Validity window. A date alone (`2027-01-15`) means the start of that day for `from` and the end of that day for `until`, in UTC. For an exact moment use a time with an offset: `"2027-01-15T23:59:00-08:00"`. |
| `validFor` | Instead of `until`: a length like `2 days`, `1 week`, `3 months`, counted from `from:`. |
| `maxUses` | Total paid uses, by anyone. |
| `maxUsesPerUser` | Paid uses per buyer email, e.g. `1`. |
| `exclusive` | `true`: never combined with other discounts. The buyer gets whichever is cheaper: this one alone, or all the others together. |

## How discounts combine

All discounts that apply to the buyer are used together (unless `exclusive`), in the buyer's favor:

1. **Percents add up and apply first.** 50% + 10% = 60% off the list price.
2. **Fixed amounts are subtracted after that.** $480 − 60% = $192, then − $20 = $172. Subtracting after the percent is better for the buyer than before.
3. **Limits cap the total discount** (`maxPercent`, `maxAmount`), and the price never goes below `minPrice` ($1 by default).

The buyer sees each discount and what it saved, and the enrollment record keeps the list price, the discount ids and the codes (`listAmount`, `discounts`, `codes`).

## Groups

A group is a named set of buyers. Membership is the union of:

- `emails:` listed in the file;
- `offerings:`: anyone who **ever** had access to one of these courses, through `students.yaml` or a paid record, even if that access has ended. New buyers join automatically;
- `file:` YAML lists under `config/` in the same repository, e.g. an export of past students from another platform. Each item is an email, or a mapping with an `email:` key.

A group is only a way to say *who*; the benefits come from the discounts that name it. One group can be used by several discounts.

## Use limits and timing

`maxUses` and `maxUsesPerUser` count paid enrollments, by anyone and per buyer email. **A use counts as soon as Stripe reports the payment** (usually within seconds), for the price on the page, at checkout and in the admin list. A full refund gives the use back as soon as Stripe reports it. While a card dispute is open the use still counts; if it is lost, the use is given back with the next deploy.

- **Starting a checkout uses nothing up.** So two people who are both on Stripe's page before either has paid can both get the last use: a checkout keeps its price until it is paid or expires, within an hour. For a hard cap, set the limit a little lower or make a code per person.
- **The code runs out between the page and "Pay & enroll":** the buyer comes back to the course page with a note that the code stopped working and the price without it. The same when an automatic discount runs out: nobody is sent to Stripe to pay more than the page showed. The price on that page is the one checkout has: a referral click that couldn't be saved doesn't lower it. If they had ticked "Email me about future classes", it stays ticked.
- **How it works:** the webhook records the enrollment first, then marks the use in Upstash Redis under the checkout's id ([`lib/discount-live-uses.ts`](../lib/discount-live-uses.ts)), so a repeated event, or the record once it is deployed, never counts twice. An enrollment paid with a credit marks its other discounts the same way. Only discounts with a limit are marked and looked up. A mark holds the checkout and discount ids and a hash of the email, and counts for 3 days; by then the deployed record has taken over. If you delete an enrollment or refund file by hand within those days, the count follows only after them.
- **Without Redis,** or while it fails, only deployed enrollments count: a purchase or a refund shows in the count after the next deploy, about 15 minutes.

## What the buyer sees

On `/p/<course>`, signed in and not yet enrolled:

- **Pay & enroll · $160**, the button shows their price.
- Under it: ~~$480~~ **$160**, and one line per discount ("Past student: −$240", "Early bird: −$80").
- A **Discount code** field with **Apply**. A code that doesn't work for them shows one message for every reason (unknown, expired, used up, not their code, not this course). That way codes can't be guessed by trying.
- **A link with the code:** `/p/<course>?code=WINTER10` (several: `?code=A&code=B`) opens with the code applied. A visitor who isn't signed in sees that the code will be applied, and keeps it through sign-in and sign-up. The code is checked exactly as if typed.
- **Codes that don't work:** each account can try 20 different ones an hour. When a course gets 100 or more in one clock hour, over all accounts, the owner gets an alert ([alerts.md](alerts.md)), at most one an hour whatever the number of courses; the server log (`[discounts]`) names the other courses that got there in that hour. It blocks nobody. Both need Upstash Redis.
- **Counting code links:** **Admin → the course → Enrollments → Promo code links** shows, per code: link opens, different browsers, people who saw the code while signed in, paid purchases with it (typed or from a link, not refunded) and the top sources. Opens need Upstash Redis, like referral clicks. Only codes configured for the course are counted. A return from sign-in and the Apply button don't count as opens; link previews and bots don't count at all.

## Making discounts in the admin

Owners can also make a discount without editing files: **Admin → the course → Enrollments → Promo codes and discounts**. The section lists every discount that can apply to the course, from `discounts.yaml` and from the admin, with its uses (for one with a limit, payments since the last deploy too), limits, dates and status (active, not started yet, ended, used up, stopped).

- **Promo code** (optional): what buyers type or get in a link, `/p/<course>?code=CODE`. Empty: no code; the discount applies by itself, so it must be limited to listed emails. A new code that anyone can use needs at least **8 characters** (**Generate** fills in a random one); limited to listed emails, 4 are enough. Codes made before this rule, and codes in `discounts.yaml`, keep working at any length from 4.
- **Discount:** a percent or an amount in the course's currency.
- **Who:** anyone with the code, or only listed emails (up to 50).
- **For:** this course, or all courses of the site, future ones too (only an owner of every course, like credits).
- **Dates** (optional): first and last day, UTC. **Limits** (optional): uses in total and per person (default 1 per person). A per-person limit needs to know who is buying: the discount shows once the buyer is signed in.
- **Name** (optional): shown to the buyer next to the price.
- **Stop** ends a discount made in the admin from now on; purchases already made keep it.

Each discount is a file, `config/discount-codes/<id>.yaml`, in the private enrollments source, read exactly like a rule of `discounts.yaml` (ids `code-…`); a stop is `config/discount-code-stops/<id>.yaml`. Both are written once, never changed. Like credits, they take effect with the next deploy (about 15 minutes). A code that's already used by another discount is refused; if two owners pick the same code within those minutes, the earlier one wins and the other is skipped (logged). An automatic discount for everyone (a sale) is still made in `discounts.yaml`.

## Not covered (yet)

- **Free enrollment (100% off):** the minimum price is $1. Add the person to `students.yaml` instead.
- **Rewards for referrals** and a discount for referred buyers: decide the amounts first (see below). Referral links already record who referred whom.

## Credits for a later class

Instead of a refund (a student missed the class, something happened), the owner can give a **credit** on **Admin → the course → Enrollments → Credits for a later class**:

- **Who:** one email, the one the student signs in with. Nobody else can use it, even with a link.
- **How much:** a free seat (the full price of the class they choose), or an amount, e.g. 400.
- **For which courses:** listed ones (you must own each), or any course of this site, future ones too (only an owner of every course, `offerings: ["*"]` in admins.yaml); optionally until a last day.
- **At checkout** it comes off that student's price automatically, once, after the other discounts and their limits (it's money they already paid). One credit per purchase, the one worth the most.
- **Covers the whole price:** the button says **Enroll with your credit**; they enroll without Stripe and can open the class right away. Their enrollment is `config/credit-enrollments/<credit>.yaml` (with the name on their account, if it has one), written once per credit, so a credit is never used twice. Delete it to revoke access.
- **Covers part:** they pay the rest with Stripe; the credit is recorded in that payment's `discounts`. While they pay, the credit is held for that student and course for a day (Upstash Redis), so it can't go to a second checkout before the payment is deployed. If the first try ends without a Stripe page, the hold ends at once; after a second try it stays for the day, because a Stripe page of an earlier try may still be open. If Redis doesn't answer in time, checkout asks them to try again later: a credit is never used without a hold. Without Redis, credits apply only when they cover the whole price.
- Each credit is a file, `config/credits/<id>.yaml`, in the private enrollments source. Delete an unused one to take it back. The ids `credit-…` are reserved in discounts.yaml.
- A credit isn't a refund: a referral reward for the original purchase stays.
- A referral reward can be paid as a credit too (**Pay as credit for a later class**, see [Rewards](#rewards)): the same kind of credit, for the referrer's email and the reward's amount.
- An enrollment with a credit gets the same welcome email as a payment (with a Resend key), and joins the Kit list only if they ticked "Email me about future classes".

## Referral links

Students (by default) open **Dashboard → Share a course** and copy their own link to each **public** course that's open for enrollment **with platform checkout** (`enrollment.amount`; a `paymentUrl` course can't carry the referral to the payment): `/p/<course>?ref=<code>`. The code names their account and is signed, so nobody can make one up for someone else. Rotating `REFERRAL_SECRET` in Vercel invalidates every link; without it, the Clerk secret key signs them.

**Courses with a sales page on a site** ([`salesPage`](./content-layout.md#offeringyaml) in offering.yaml): the link points there instead, `/s/<site>?ref=<code>&c=<course>` or `/s/<site>/<page>?ref=<code>&c=<course>`, when anyone may read that page now (open, not private, not for members or groups only) and it is the sales page of that course only; otherwise it stays `/p/<course>?ref=<code>`. `?ref` on `/p/<course>` keeps working, so links shared earlier still count.

- A click on the sales page is recorded exactly like one on `/p`: the same signed cookie, preview and bot filtering, counters and move into the profile on sign-in ([`lib/referral-sales-page.ts`](../lib/referral-sales-page.ts)). The course (`c`) is part of the signed click, so a click only ever counts for the course its link named.
- It counts (when opened, when it moves into the profile, at checkout) only while that page is still exactly that course's sales page and open to anyone. If `salesPage` moves to another course, or the page becomes private, a draft or for members only, earlier clicks on it are dropped; they never go to another course.
- `?ref` on a site page without `c`, or on any other site page, counts for nothing: a page that is no course's sales page or isn't that course's, a page two courses both name, or a site of another customer.
- Which courses get a link doesn't change: the course itself must be **public**. A course whose `/p` page is unlisted gets no link even if its sales page is a public site page. Launch it as public to share it; the link then goes to the sales page.

### Settings: `config/referrals.yaml`

The file lives in the customer's private users repo. Every key is optional; without the file, the defaults shown apply:

```yaml
attribution: first        # first | last: which click gets the credit
windowDays: 60            # a click counts for purchases within this many days (1–365)
share: enrolled           # who gets links: enrolled (this course) | enrolledAny (any course
                          # of this customer) | approved (promoters only) | anyone (signed in)
eligible: newCustomers    # newCustomers: never bought this course | newAccounts: also
                          # signed up after the click
promoters: [blogger@example.com]   # may share without enrolling
disabled: [spammer@example.com]    # their links stop counting (and disappear from their page)
shareGroups: [xl-course-students]  # members of these groups (from discounts.yaml) may share too,
                                   # like promoters: e.g. past students who never bought here
notNewGroups: [xl-course-students] # buyers in these groups are never new: no credit, no referred discount
offerings:                # per course, overriding the keys above (not the lists)
  my-course: { attribution: last, windowDays: 30, rewards: { holdDays: 30 } }
rewards:                  # see "Rewards" below; without it nobody gets anything
  holdDays: 14            # the referrer's reward is due this long after the course starts
                          # (after the payment for late joiners; waits without a startDate)
  cashbackDays: 180       # cashback only onto the referrer's payment this recent (0: by hand only)
  referrer:               # the referrer's reward, by the date of the referred payment
    - { from: 2026-12-01, amount: 20 }
  referred:               # off the referred buyer's price, by the date they pay
    - { from: 2026-12-01, amount: 20 }
```

"Enrolled" means paid and not refunded, or a `students.yaml` row for the course. Alumni rows count.

`shareGroups` and `notNewGroups` name groups of `config/discounts.yaml` (see "Groups" above), so one list of past students serves both discounts and referrals. A name that isn't a group there stops the build. A typical setup for past students of another platform: both set to the same group, so they get links and their friends count, but a past student buying through another past student's link doesn't.

### How a click is attributed

- **Recording:** a click is kept per course, with both the first and the last link opened (a click on the course's sales page is kept under that page and course, and counts for the course merged with its `/p` clicks). Until the visitor signs in, it lives in a cookie, signed together with its time, so it can't be backdated. On sign-in (dashboard, the course page, or checkout), the clicks move into their stored state (`referrals`, [user-state.md](user-state.md): Upstash Redis keyed by their email, or Clerk metadata without Redis) with the referrer's verified user id, so they survive a new device. Self-clicks and bad codes are dropped, and so is a click for a slug that isn't an offering with a landing page (public or unlisted; a draft's clicks are kept). The stored state holds up to 40 courses; a new one over that takes the place of clicks no purchase can count any more, then of the course clicked longest ago.
- **At checkout:** the counting click is the first or the last, per `attribution`, inside `windowDays`. If the first click is too old, the last one can still count. The purchase is credited only if all of these hold:
  - the referrer's link still counts (`share`, `promoters`, `shareGroups`, not `disabled`);
  - the buyer isn't the referrer (same account or email). Every address of the referrer's (primary and verified ones) is compared with the checkout email and the buyer's verified addresses; for this check `name+tag@…` counts as `name@…`, and Gmail addresses ignore dots, googlemail.com being gmail.com;
  - the buyer is new to the course (`eligible`). A refunded purchase, a `students.yaml` row or a `notNewGroups` group means not new;
  - the referrer and the buyer aren't in one [household](#within-one-household).

  The enrollment record gets `referredBy: <referrer's user id>` (no email). Nothing ever blocks the checkout.

### Clicks and conversion

These need Upstash Redis from the Vercel Marketplace (`KV_REST_API_URL` / `KV_REST_API_TOKEN`). Without it, nothing is counted and the rest works.

- Per course and referrer the platform keeps:
  - clicks;
  - people: an estimate of different browsers, from an anonymous random cookie;
  - sign-ups: accounts created after the click;
  - the referring sites' host names.
- Not counted:
  - clicks from link previews (Telegram, WhatsApp, Facebook…) and bots;
  - clicks on the link of someone who may not share that course (`share`, `promoters`, `shareGroups`, `disabled`). A change shows in the counts within about 10 minutes;
  - clicks past a daily limit (UTC): 60 per IP address (IPv6 by its /64) over all links, 1000 per link ([`lib/referral-click-throttle.ts`](../lib/referral-click-throttle.ts)).
- Counting runs after the page is sent and only feeds the reports. A click that isn't counted, or a count that fails, changes neither the page nor who gets the credit for a purchase ([above](#how-a-click-is-attributed)).
- No IP addresses, names or emails are stored. The daily limit keeps a keyed hash (HMAC) of the address for two days.

### Reports

- **The referrer** sees, on their Share a course page: clicks, people, sign-ups, paid purchases, and their rewards (coming, due, paid; a reward paid as a credit shows as paid "as credit for your next class"). They never see who clicked or bought.
- **Owners** see **Admin → the course → Referrals**. Per referrer (email):
  - clicks, people and sign-ups;
  - paid purchases, the people → paid rate, refunds, amounts, and **settled** purchases (past `holdDays`);
  - the top sources;
  - the settings in effect, and whether the link is disabled.
- Promoters must disclose that they may earn a reward; the page reminds them.

### Rewards

Both amounts are set under `rewards:` as dated steps, in the course's currency. A step applies from its date until the next one; `amount: 0` stops it. Changing a rate later doesn't change rewards already earned: each purchase uses the step in force on its payment day. Announce a change to promoters before its date.

- **The referred buyer** gets `referred` off their price at checkout (the discount `referral` in reports; that id is reserved in discounts.yaml). It combines with other discounts under the usual `limits:`; an exclusive discount that is better replaces it. Only new buyers are credited (see `eligible`), so it never stacks with a returning-student discount. Signed-in buyers see it on the course page.
- **The referrer** earns `referrer` per credited purchase, at most what that buyer paid. There is no cap on how many. A reward is:
  - **coming** until `holdDays` after the course starts (`startDate` in offering.yaml); for someone who joins after the start, `holdDays` after their payment. Without a start date it waits until one is set;
  - **due** after that;
  - **paid** once the owner pays it;
  - nothing if the purchase was refunded first, or its card dispute was lost.
- **Disputed purchase:** while a card dispute of the referred purchase is open, its reward stays on hold, whatever the date; once it is won, the reward goes on as before.
- **Refunded (or a dispute lost) after payout:** the reward is owed back and is taken off the same referrer's next due rewards (same currency, oldest first), shown as "less $20 for a refunded referral". A reward taken off in full is recorded as an **offset** (nothing is sent). A credit for a later class instead of a refund isn't a refund: the reward stays.
- **Paying** is always the owner's click, on **Admin → the course → Referrals → Rewards**:
  - **Pay as cashback:** a partial Stripe refund of the reward on the referrer's own newest platform payment from the last `cashbackDays` (same currency) that has room, among the courses whose payments the admin paying may see (an owner of one course never refunds the referrer's payment for another). Sending a cashback needs Upstash Redis (the lock below); without it the button says so and nothing is sent (a cashback Stripe already made, or an offset, is still recorded). A cashback always leaves at least $1 of that payment, so it never becomes a full refund and the referrer keeps access. The refund is tagged (`metadata.kind: referral_reward`), and the webhook ignores partial refunds, so it isn't counted as a refund.
  - **Pay N due as cashback:** the same for every due reward of the course; those that can't go back as cashback (no recent platform payment: alumni, promoters, payments made before the platform) stay due.
  - **Pay as credit for a later class:** a [credit](#credits-for-a-later-class) for the referrer's verified email (their primary address in Clerk when verified, else another verified one; with none verified nothing is given and the button says so), worth the reward, in its currency, for this site's courses. The credit is written with `offerings: all` (any course of the customer, future ones too) when the admin paying owns every course (`offerings: ["*"]` in admins.yaml), else with the list of courses that admin owns. It comes off the referrer's price at their next checkout, like any credit, and shows under Enrollments → Credits for a later class. Nothing moves on Stripe. This is the way to pay referrers with no recent platform payment (past students of another platform, promoters), where cashback can't go: for them the Rewards table offers it first. It needs Upstash Redis (the lock below), as a cashback does.
  - **Pay N due as credit:** the same for every due reward of the course (e.g. those left after **Pay N due as cashback**).
  - **Mark paid by hand:** for paying outside the platform (bank transfer, PayPal, a refund made in Stripe by hand). First check that the reward is still due and that the two people aren't in one household, then send the money, then mark it paid. If the household check then refuses a reward you already sent, [confirm it](#within-one-household).
- Before a cashback, a credit or a manual mark, the referred purchase is checked on Stripe: if it was refunded (even partly) or disputed since the last deploy, nothing is paid. After a dispute, Stripe is asked for every dispute of that payment: the reward is paid only when all of them were won, or closed before they became one. Payouts onto one payment run one at a time (a lock in Upstash Redis), and if cashbacks ever add up to a whole payment, the webhook still doesn't treat it as a refund of the course.
- Each paid reward is a write-once record, `config/referral-payouts/<referred checkout>.yaml` (user ids, Stripe ids and the credit's id only, no emails), in the enrollments source, with `method: cashback | credit | manual | offset` (and `household: same | unchecked` on one [confirmed](#within-one-household) as sent by hand). It shows after the next deploy. Paying again before then is safe: the record is checked in the source itself, the referrer's payments are searched for a tagged refund, and Stripe refunds carry an idempotency key. If a cashback went out but its record couldn't be written, paying again only writes the record. A cashback is recorded only once Stripe reports it succeeded; while it is pending, paying again waits for it (no credit is given meanwhile), and after a failure it can be tried again.
- A reward's credit has an id made from the referred checkout, so a reward never gets two credits. The credit (`config/credits/<id>.yaml`) is written first, then the payout record: if the record couldn't be written, paying again in any way (cashback, credit or by hand) finds the credit and only writes the record. A reward paid as credit whose purchase is refunded later is taken off the referrer's next rewards like any other; the credit itself stays (delete its file, if unused, to take it back as well).
- **Stripe key:** paying rewards checks Stripe first, also when marking one paid by hand, so the restricted key (`STRIPE_SECRET_KEY`) also needs PaymentIntents: Read, Charges: Read and Refunds: Read; cashback needs Refunds: Write. The reward of a purchase that was disputed also needs Disputes: Read. Without them the Rewards buttons say so and record nothing.
- **Not yet:** cashback onto payments made before the platform (e.g. through another checkout in the same Stripe account) is a follow-up; pay those by hand.
- Taxes: rewards paid out may be reportable income for the referrer; ask your accountant.

#### Within one household

A referral within one [household](./household.md) earns no reward ([`lib/referral-household.ts`](../lib/referral-household.ts)).

- **A household** is the payer (or the student who hosts it) plus everyone an owner ever approved for them, in any course of the customer. Two of the approved members count too. Someone removed later still counts; requests that are pending or were declined don't. Approved by mistake? Delete the `approve` file.
- **At checkout** such a purchase isn't credited: no reward, and no referral discount for the buyer. The purchase itself goes through as usual. If the household files can't be read, it is credited, and the check before paying decides.
- **Approved after the purchase:** the reward ends, whether in its hold or due. The Rewards table says "No reward: same household", and the referrer's page gives the reason without naming anyone. Both go by the emails people paid with.
- **Before every payout** (cashback, credit, by hand, or all due at once) both people's verified addresses in Clerk are compared too, so paying can find a household the table doesn't show. If Clerk doesn't answer, or no address of the referrer's is left (a deleted account that never paid here), nothing is paid and the page says so. A cashback or credit already sent is still recorded first.
- **Already sent by hand:** when the check refuses a mark by hand, the page says "Not recorded" and why, and asks whether you already sent the money. **I already sent $20, record it** writes the usual by-hand record of that amount, with `household: same` (one household) or `household: unchecked` (Clerk didn't answer, or no address was left). Without that confirmation nothing is recorded. A due reward that has turned into "No reward: same household" offers the same under "Already sent by hand?". The other checks stay (not in its hold, not refunded, not paid before), a changed amount has to be confirmed again, and a reward that is nothing after what the referrer owes back can't be confirmed. Cashback and credit can't be confirmed this way.
- **Already paid** rewards stay paid: the row is flagged and nothing is taken back because of the household (a refund of the purchase still counts as [above](#rewards)).
- An approval counts after the next deploy (about 15 minutes). Only households approved here are known.
