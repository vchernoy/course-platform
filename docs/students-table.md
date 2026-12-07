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

To change someone's access, use the Enrollments page for now. Actions from the row come next (#167). Past XL students who are only in user groups (`config/groups`) are not listed here; see Admin → Groups.
