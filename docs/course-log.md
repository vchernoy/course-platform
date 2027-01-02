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

**What stays.** A file deleted from the users repository is still in its Git history: see
[the next section](#old-versions-in-the-users-repository). The builds that Vercel keeps contain the enrollment
files of their day: Vercel deletes a build after 30 days by default, but keeps the last 20 of production, and a
deleted build can be restored for a while ([deployment retention](https://vercel.com/docs/deployment-retention)).
The privacy page says that both can hold older versions: change it when that changes.

## Old versions in the users repository

The platform never removes history. The repository's owner does it by hand, in two ways:

| | When | What goes |
|---|---|---|
| [Shorten the history](#shorten-the-history) | Once a year | Everything older than 12 months |
| [Remove one person](#remove-one-person-from-the-history) | After a deletion request, if it can't wait for that | That person's files and lines, in every version |

Both replace the branch with a forced push. Use your own Git access for it, never one of the platform's tokens.

- **Before:** merge or close open pull requests and delete branches you don't need. A branch from before, merged
  later, brings the old history back. If a branch rule forbids forced pushes, lift it meanwhile.
- **After:** delete your other clones and clone again, for the same reason: `git pull` and `git push` in an old
  clone bring it all back. The new commit starts one ordinary deploy.
- **GitHub can still show an old commit** to someone who knows its id or opens an old pull request. Only
  GitHub Support removes those, and only for sensitive data
  ([removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)).
- The daily copies on `student-log` need none of this: that branch always has a single commit.

### Shorten the history

[`scripts/trim-users-history.ts`](../scripts/trim-users-history.ts) turns everything older than 12 months into one
starting commit with the same files, and puts the later commits on top. It needs Git 2.32 or later. `--branch` is
the branch that the site reads. Look first, then replace it:

```sh
npx tsx scripts/trim-users-history.ts git@github.com:acme/acme-users.git --branch main
npx tsx scripts/trim-users-history.ts git@github.com:acme/acme-users.git --branch main --push
```

- **Nothing changes without `--push`.** The first command does all the work in a temporary copy, which is removed
  at the end, and prints numbers and dates: no file names, emails or commit messages. If the script is killed, the
  copy can stay: delete the folder `history-trim-…` in your computer's temporary folder.
- **The files stay the same.** It compares them before and after, in the newest version and in every version that
  stays, and stops if anything differs.
- **Nothing is lost if a payment is recorded meanwhile.** Then the push is refused and the script says so: run it
  again.
- **`--months`** sets another limit, from 6 to 120. Not less, because a card dispute can arrive months after a payment.
- **What the later commits keep:** author, dates and message. Their ids change, and a signature goes ("Verified" on
  GitHub), because it was for the old commit.
- **Merges stay merges.** One exception: a side branch from before the starting commit can hold files that were
  deleted long ago, so its own commits go, and its merge stays as one commit with the same files. The script says
  how many commits that is, and with `--push` it stops, because some of them can be recent. To agree, add
  `--drop-side-commits`.
- **A commit with a wrong date:** one that is built on a later commit counts as at least as late, so a wrong old
  date never removes newer history.
- **Only the named branch changes.** Other branches and tags with older commits are counted in the output: delete
  them, or run the script for each branch.

### Remove one person from the history

Keep what accounting, refunds and disputes need: this can't be undone.

It needs [git filter-repo](https://github.com/newren/git-filter-repo), which isn't part of Git: install it with
`brew install git-filter-repo`, `pipx install git-filter-repo` or your system's packages.

1. Delete the person's files and lines in the repository as it is now, with an ordinary commit. Step 4 would
   otherwise write `***REMOVED***` into a file that the site reads, which can make it invalid.
2. Make a fresh clone, note the commit it has and its files, and list every file that ever held the email. Files of
   the `student-log` branch can be in the list too (`<customer>/…`): leave them out, they go by themselves.

   ```sh
   git clone git@github.com:acme/acme-users.git users-rewrite
   cd users-rewrite
   before=$(git rev-parse origin/main)
   files=$(git rev-parse 'origin/main^{tree}')
   git log --all -i --format= --name-only -S "student@example.com" | sort -u
   ```

   Replies and status changes of a question or message are in folders named after its id, without the email
   ([help-questions.md](help-questions.md)).

3. Remove the files that are only about this person from every version, with one `--path` for each file or folder:

   ```sh
   git filter-repo --invert-paths \
     --path config/subscribers/news/0123456789abcdef.yaml \
     --path config/contact-replies/my-site/2027-03/20270314-0123456789-1
   ```

4. For a line in a file that stays, such as `config/students.yaml`, write the line exactly as it was there
   (`- email: student@example.com`) in a file outside the clone, one for each text to remove, and replace it in
   every version. This changes every file that has the text, so the email alone would also go from the payment
   records you keep:

   ```sh
   git filter-repo --replace-text ../remove.txt
   ```

   A text is also replaced where it is part of a longer one: `student@example.co` is the start of
   `student@example.com`. Step 5 shows it when a file of today has changed.

5. Check that the files as they are today didn't change. This must print `same`:

   ```sh
   test "$(git rev-parse 'main^{tree}')" = "$files" && echo same || echo DIFFERENT
   ```

   If it prints `DIFFERENT`, a path or text was too wide, and files of other people are lost in this clone. Don't
   push: delete the clone and start again at step 2.

   Run the `git log` command of step 2 again: only the records you keep and files of `student-log` may be left.
   Then replace the branch. `git filter-repo` removes the address of the repository on purpose, so add it again:

   ```sh
   git remote add origin git@github.com:acme/acme-users.git
   git push --force-with-lease=main:$before origin main
   ```

   If the push is refused as `stale info`, something was recorded meanwhile and nothing is lost: delete the clone
   and start again at step 2.
6. Delete the clone and the file with the texts. If other branches held the person's files, delete them.

## The privacy page

The [privacy page](../app/privacy/page.tsx) tells people about the log, the cookies and the services that get
their data. Change it together with what is logged, stored or sent. `tests/privacy-page.spec.tsx` fails when the
code sets a cookie or calls a service the page doesn't name.
