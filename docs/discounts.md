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

`maxUses` and `maxUsesPerUser` count paid enrollments **that are already live**. A fully refunded purchase doesn't count, so the use is given back. A purchase becomes visible to the count after the next deploy, about 15 minutes. Several people buying with the same last-use code within those minutes could go over the limit by a few. For a hard cap, use a lower limit or a code per person.

## What the buyer sees

On `/p/<course>`, signed in and not yet enrolled:

- **Pay & enroll · $160**, the button shows their price.
- Under it: ~~$480~~ **$160**, and one line per discount ("Past student: −$240", "Early bird: −$80").
- A **Discount code** field with **Apply**. A code that doesn't work for them shows one message for every reason (unknown, expired, used up, not their code, not this course). That way codes can't be guessed by trying.

## Not covered (yet)

- **Free enrollment (100% off):** the minimum price is $1. Add the person to `students.yaml` instead.
- **Rewards for referrals** and a discount for referred buyers: decide the amounts first (see below). Referral links already record who referred whom.

## Referral links

Any signed-in user can open **Dashboard → Share a course** and copy their own link to each **public** course that's open for enrollment **with platform checkout** (`enrollment.amount`; a `paymentUrl` course can't carry the referral to the payment): `/p/<course>?ref=<code>`. The code names their account and is signed, so nobody can make one up for someone else (rotating `REFERRAL_SECRET` in Vercel invalidates every link; without it the Clerk secret key signs them).

- **Remembering:** whoever opens such a link keeps the code for 30 days in a cookie; the last link clicked wins.
- **When they pay:** the enrollment record gets `referredBy: <referrer's user id>` (no email). Not counted: the referrer themselves (same account or email), and buyers who were this customer's students before.
- **Reports:** the referrer sees counts on their Share a course page (never who bought). Owners see **Admin → the course → Referrals**: per referrer, paid and refunded purchases, what was paid, and what is **settled** (past the 14-day refund window).
- **Rewards:** worked out and paid by hand from that report for now. Promoters must disclose that they may earn a reward; the page reminds them.
