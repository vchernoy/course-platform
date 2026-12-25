# Household members

One payment covers one household: a spouse or partner, a child, a parent. Only the payer can ask to add someone; the owner approves; the platform does the rest. A member never sees the form, so they can't add anyone else.

## Setting

`offering.yaml`:

```yaml
householdSeats: 1   # people one payment may add (default 1); 0 turns this off
```

## How it works

1. **The payer asks.** On the course page or its Help page, the payer of a paid, non-refunded enrollment sees **Household members**. They choose who it is, give the email, and confirm "we live in one household".
   - Not allowed: their own email, someone who already has access, sample addresses, or more people than `householdSeats`.
2. **You're notified.** The alert channels ([alerts.md](alerts.md)) get "Household member requested", with emails masked and a link to the review page.
3. **You decide** on `/admin/offerings/<slug>/enrollments`. Under each payment you can **Approve** or **Decline** a request, **Remove** a member, or **Add a household member** directly, e.g. when someone asked you in a chat.
4. **When you approve**, the platform:
   - gives the member the payer's access, with the same course and the same end date;
   - sends them a welcome email saying who added them (needs `RESEND_API_KEY`);
   - does **not** add them to your Kit list: the payer gave their address, the member didn't agree to a mailing list. They can sign up with **Notify me** on the course page.

   A refund of the payment removes everyone in that household. While the payment has an open [card dispute](selling-a-course.md#refunds-and-changes), their access is paused with the payer's and the household can't be changed; it comes back if the dispute is won. Changes go live with the next deploy, about 15 minutes. Members' [personal Zoom links](content-layout.md#live-sessions) stop working at once, unless they have access in another way; when the household pays again and you approve the member for the new payment, their link comes back by itself.

## Referral rewards

A referral inside one household earns no reward ([Discounts → Rewards](./discounts.md#within-one-household)). When a pending request would end a reward that isn't paid yet, the request says so before you decide: "A referred B; approving ends a $20 reward". For a course whose payments you can't see, it says only that there is one. A reward already paid stays paid. The note goes by the emails people paid with, so it can miss a reward of someone who never paid through the site; the check before paying doesn't.

## Students who didn't pay through the site

You can add a household member to **any** student: someone given access by hand (Student access), with a credit, or in `students.yaml`. On the enrollments page, under **Household members**, use **Add a household member to any student**: the student's email, who the person is, and their email. If that student paid, the member goes to their payment instead.

- The member gets the student's own access: same course, same last day, same recordings. It follows the student. Extend the student's access, and the member's is extended too. Close or end it, and the member loses access as well.
- A household member can't host a household of their own (no chains): add people to the main student.
- Up to `householdSeats` people per student. The same checks apply as for payers: no one who already has access, no own email, no sample addresses.
- They get the welcome email (not Kit), and the list under the form shows each student's household with **Remove**.

These households are stored like the others, in `config/household/h_<hash>/…`. The folder name is a hash of the course and the student's email, so the email isn't in the path. Each file also has `host:` (the student's email).

## Where it is stored

Every step is one file in the customer's private users repository, next to the enrollments:
`config/household/<checkout session id>/<number>.yaml` (0001, 0002, …), with `request`, `approve`, `decline` or `remove`, the email, the relation, the time and who decided.
- Every change first re-reads the household from the repository (not from the deployed site), so seat limits hold between deploys. Steps are numbered per payment. If two changes happen at the same moment, the second can't take the same number; it is refused with "try again".
- The platform never edits these files. The current state is all steps in time order.
- To undo one step by hand, delete its file.
- No email appears in file names or commit messages. A member's name is not in these files: the payer types only the email ([names next to emails](students-table.md#names-next-to-emails)).

## Reports

The enrollments page and its CSV show:
- each payment with its household members and their relation;
- participants: payers plus members;
- received, refunded, net and the average payment;
- totals by discount or promo code;
- household requests by relation: asked, approved, declined and pending.

The CSV has one row per participant (`role` = `payer` or `household`, `relation`, `payer_email`). Members of a student who didn't pay come after the payments, with that student in `payer_email`.
