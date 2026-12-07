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
- **Status:** active (has access now); closed (an owner closed it); refunded (the only way in was a refunded payment); expired (otherwise).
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

To change someone's access, use the Enrollments page for now. Actions from the row come next (#167).
