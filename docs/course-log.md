# Course log and course record

A dated record of how each student used a course, so that you can show it when a buyer disputes a
payment, and answer "I paid but never got anything".

- **The log** is kept per student and course, in Redis ([`lib/course-log.ts`](../lib/course-log.ts)).
- **The course record** is one page per student for the course's owners: payment, access, the log as a
  timeline, self-test scores and messages, made to be printed.

## What is logged

One entry per day and item, with the first time, the last time and how often. Not every click, no IP
address, no device.

| Entry | When | Recorded by |
|---|---|---|
| Page opened | A lesson page is opened | the site |
| Page marked done | **Mark as done** is saved (taking the mark off isn't logged) | the site |
| Self-test | A score is saved after **Check answers**; the entry keeps the last score of the day | the site |
| Recording played | Real time while the player says it is playing, sent after the first minute, then every five, and when it is paused or the page is left | the student's browser |
| Zoom link opened | **Join on Zoom** is pressed on a lesson page with a live session | the student's browser |

- **Entries from the browser are weaker evidence,** and the page says which they are. The server accepts
  them only from a signed-in person with access, for a recording or a live session that is on that lesson
  page, and never counts more minutes than have really passed (plus at most six), over all tabs together
  ([`lib/course-log-report.ts`](../lib/course-log-report.ts)).
- **Only recordings in the renewing Bunny player** ([video-bunny.md](video-bunny.md)) report minutes: not
  YouTube, Vimeo or Cloudflare videos, nor Bunny videos written inline in MDX.
- **Attendance** of a live session isn't here: see Zoom's own reports.
- **Who isn't logged:** the course's owners and editors, unless they are enrolled in the course
  themselves, and nobody in "view as". Pages that aren't open to students yet aren't logged for anyone.
- **It never gets in the way:** an entry is one Redis command after the response is sent, given up after
  three seconds. When Redis fails, the entry is lost, a line goes to the server log (without the email), and the student notices nothing.
- **Without Redis there is no log.** It never goes to Clerk metadata.

## Storage and limits

| Redis key | What |
|---|---|
| `ap:log:<course>:<sha256 of the email>` | A hash: `<day>\|<kind>\|<item>` → `<first>,<last>,<number>` (Unix seconds; the number is seconds for a recording; a self-test adds `,<score>,<total>`), plus `email`, `course`, `last`, `credited` (up to when played time was counted), `dropped`, `ended` (since when the daily job has found no access) and `held` (when it was to be deleted before the job kept it longer) |
| `ap:logs` | The set of those keys, for the daily job |

- Days are UTC.
- **At most 1,000 entries per student and course** (about 60 KB; a typical course makes 100 to 200, about
  10 KB). Past that, the entries of the oldest days are dropped first, and the course record says how many.
- **Redis use:** one command (an atomic script) per page opened, page marked done or self-test, on top of
  the one or two the page already needs to read progress; about 20 for a recording of an hour and a half.

## When it is deleted

By Redis itself: each log has an expiry.

- **A year after access to the course ends:** the last day of access, a refund, or an owner closing it.
- **Access without an end date:** a year after the last entry. If that access was gone for a while and came back
  (a dispute won, a closure undone), not before a year after it had ended, so the log isn't deleted that same day.
- Every entry keeps the log for at least a year from then. The daily job
  ([user-state.md](user-state.md#daily-backup)) sets the exact time from the access of that day, because
  access can be extended, closed or moved ([`lib/course-log-expiry.ts`](../lib/course-log-expiry.ts)).
- **The year starts once:** the first day the job finds no access, it notes since when (`ended`). If they get
  access again, the note goes and that access counts.
- **No end on record** (a household place that ended, a row deleted by hand, a payment held by a dispute, a
  course that is gone from the site): a year from the day the job first finds it so. The same when the end on
  record is more than a week old by then: it belongs to an earlier access, such as a first purchase that ran
  out before a second one was refunded.
- **Access moved to another email:** the log stays under the old email, and is deleted a year after the move.
- **When in doubt it is kept:** while a customer's access data can't be read, nothing is deleted and the
  owner gets an alert.

## Daily copy

The same job writes the logs of each customer's courses to the branch `student-log` of that customer's
private users repository, next to the copy of student state: `<customer>/course-log/<day>.json` for the
last 7 days, or longer for the last good one after a loss ([user-state.md](user-state.md#daily-backup)). No
deploy is built from that branch. If GitHub refuses the logs, the student state is copied without them and the
owner gets an alert.
[Restoring](user-state.md#restoring) adds only entries that Redis lacks, and leaves out logs whose year is over.

## The course record

**Admin → course → Students → tick one person → Course record.** Only owners of the course see it (the same
check as Enrollments; not editors or viewers). It shows this course only, and a household member's page
doesn't name who paid. A payment with an open dispute says **Payment disputed**, one whose dispute was lost
**Dispute lost**. The address has a hash instead of the email, and the page is never cached or indexed.
Times are UTC. **Print or save as PDF** makes the file.

What to do with it in a dispute: [selling-a-course.md](selling-a-course.md#answering-a-dispute).

## A request to delete someone's data

1. With the Redis variables in your shell (never commit them), look first, then delete:

   ```sh
   npx tsx scripts/delete-course-log.ts student@example.com --dry-run
   npx tsx scripts/delete-course-log.ts student@example.com
   ```

   `--course <slug>` limits it to one course. Someone who changed their email has a log under each.
2. The daily copies drop it by themselves: the next one doesn't have it, and the last that does is
   deleted 7 days after its date, or at most 30 if it is held as the last good copy
   ([user-state.md](user-state.md#daily-backup)). Don't restore a copy from before the deletion, or delete
   again after it.
3. If they keep their access and go on using the course, a new log starts. Close their access first.

This script deletes only the log. The rest of what the [privacy page](../app/privacy/page.tsx) promises is done by hand:

| What | Where |
|---|---|
| Account | Clerk → **Users**. Delete it before the student state: while it exists, the daily job copies its old metadata back to Redis. |
| Progress, self-test scores, Telegram link, referral clicks | Redis: `DEL ap:user:<hash>` and `SREM ap:users ap:user:<hash>`, where the hash is the SHA-256 of the email, trimmed and in lower case. The daily copies drop it as they drop the log. |
| Enrollment, mailing list sign-ups (`config/subscribers`), questions and contact messages | The customer's private users repository. Keep what accounting, refunds and disputes need. |
| Mailing list | Kit: delete the subscriber. |
| Class registrations | Zoom → the meeting → **Registrants**. |

**What stays.** A file deleted from the users repository is still in its Git history, and nothing removes old
history. The builds that Vercel keeps contain the enrollment files of their day: Vercel deletes a build after
30 days by default, but keeps the last 20 of production, and a deleted build can be restored for a while
([deployment retention](https://vercel.com/docs/deployment-retention)). The privacy page says that both can hold
older versions: change it when that changes.

## The privacy page

The [privacy page](../app/privacy/page.tsx) tells people about the log, the cookies and the services that get
their data. Change it together with what is logged, stored or sent. `tests/privacy-page.spec.tsx` fails when the
code sets a cookie or calls a service the page doesn't name.
