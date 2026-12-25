# Students table

`/admin/offerings/<slug>/students` (owners only; "Students (new)" on the course's admin page). One row per person per course, built from the data that already exists:
- payments, including refunded ones;
- household members, of a payment or of any student;
- access given by hand;
- credits;
- `students.yaml`.

The rows are built on the server, and the browser filters them. That is fine for hundreds of people.

- **Default:** this course, active students.
- **Filter chips** come in rows: Course (this, other courses, all), How, Status, Only (discount or code, has household members, is a household member, paid twice), plus a search by email, name or the household's main student. Chips in one row combine with OR; rows combine with AND.
- **The page address keeps the filters**, so you can share a view or bookmark it.
- **Download CSV** exports exactly the rows shown.
- **Status:** active (has access now); closed (an owner closed it); payment disputed (the payment that covers them has an open card dispute, so access is paused; [more](selling-a-course.md#refunds-and-changes)); refunded (the only way in was a refunded payment, or one whose dispute was lost); expired (otherwise).
- **Data is as of the last deploy**, like the rest of the admin.

## Past students (previous platform)

People who bought on XL are in the **Past (XL)** course chip: one row each, with the status **Past**. Each row shows their name, total paid, every purchase (date, product, amount) and whether they unsubscribed from the old list. Choosing that chip turns on the Past status as well. **Not in any new course** shows who hasn't joined anything on this platform yet. Only owners of the whole customer see them.

The data comes from `config/past-students.yaml` in the private users repository:

```yaml
- email: someone@mail.com
  name: Some One
  purchases:
    - { product: "Курс …", date: 2024-09-20, amount: 420, currency: usd }   # amount in dollars
  unsubscribed: false
```

It is made from the XL export (`imports/xl/build_past_students.py`). It grants no access. Entries without a valid email are skipped with a warning in the logs. Only `config/` and `content/` of that repository are deployed, so the raw exports in `imports/` never reach the site.

## Acting on students

Tick people in the table (the box in the header ticks everyone shown). Hiding someone with a filter also unticks them, so an action never reaches people you can't see. A panel above the table offers the same forms as the Enrollments page, filled in for them. Every action is for this page's course (a discount or a credit can also be for all courses). After saving, the page comes back with the same filters and a line saying what happened. Like the rest of the admin, changes take effect with the next deploy (about 15 minutes).

For one person:
- **Give access** or **Extend access**: with an optional last day. The welcome email checkbox is ticked for someone new and unticked for an extension.
- **Send the welcome email again**: for someone with access now.
- **Add a household member**: for a student with access who isn't someone's member themselves. A payer's member goes to their payment, as on Enrollments.
- **Give a credit** for a later class.
- **Personal discount**: no code; it applies by itself when they buy while signed in with that email, once.
- **Course record**: opens one printable page with their payment, access, what they used in this course and when, self-tests and messages ([course-log.md](course-log.md)).
- **Refund**: a link that opens each of their payments in Stripe (search by the Checkout session). Refund there; the platform closes their access when Stripe reports the refund. To close access without a refund, use Enrollments.

For several people:
- **Personal discount for all of them** (up to 50 at once; for more, make a group in `discounts.yaml`).
- **Emails for a mailing list**: a CSV (`email,first_name`) to import into Kit. People who unsubscribed from the old list are left out. Import only people who agreed to get your emails.

The platform sends no email about discounts or credits: tell the people yourself. Closing or moving access, approving household requests and the full history stay on the Enrollments page.

