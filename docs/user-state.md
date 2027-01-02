# Student state (Redis, keyed by email)

What each student does on the site, kept per person:

| Field | What | Written by |
|---|---|---|
| `progress` | Pages marked done, per offering | "Mark as done" ([`lib/progress-store.ts`](../lib/progress-store.ts)) |
| `selftests` | Last score per self-test, per offering | Self-tests on lesson pages ([`lib/self-test-store.ts`](../lib/self-test-store.ts)) |
| `lastPages` | The last page opened, per offering | Opening a lesson page ([`lib/last-page-visit.ts`](../lib/last-page-visit.ts)) |
| `telegram` | Linked Telegram account and the groups the bot let them into | The Telegram bot and its daily cleanup ([telegram.md](telegram.md)) |
| `zoomPayments` | Live payment state per offering (paid, refunded, disputed, an owner's closure), and which of the person's Zoom registrations the platform cancelled. A refund that ends a household member's place is also marked as refunded in the member's own state. A card dispute is kept by its Stripe id under `disputes` with its state (`open`, `won`, `lost`), also for the household members it reaches; a win replaces `open`, so nothing of the pause stays | The Stripe webhook, credit checkouts, the admin's access changes, the lesson page's Zoom link ([`lib/zoom-join.ts`](../lib/zoom-join.ts)) |
| `referrals` | Referral clicks per course (first and last), up to 40 courses | Sign-in, course pages, checkout ([discounts.md](discounts.md)) |

The dated log of pages opened, recordings played and so on is kept apart from this: [course-log.md](course-log.md).

## Where it is stored

With Upstash Redis configured (the same variables as the other Redis features: `KV_REST_API_URL` /
`KV_REST_API_TOKEN` from the Vercel Marketplace, or `UPSTASH_REDIS_REST_URL` /
`UPSTASH_REDIS_REST_TOKEN`), the state is in Redis ([`lib/user-state.ts`](../lib/user-state.ts)):

- one hash per person, `ap:user:<sha256 of the normalized email>` (no email in any key), with the
  fields above as JSON, plus `email`, `migrated` (which Clerk user ids were copied in, and when),
  `clerkId` (the Clerk user that wrote last) and `updatedAt`;
- a set `ap:users` of every person's key (the admin's self-test report, the Telegram group list and
  cleanup, the backup).

Self-test scores have a size limit per person, over all their courses, and the oldest go first
([`lib/self-test-results.ts`](../lib/self-test-results.ts)): 12,000 bytes in Redis (about 450 scores),
1,200 in Clerk metadata (about 45), which holds 8 KB in all. A dropped score shows as "not taken yet"
on the course page. Scores saved under the old limit stay; nothing to migrate. The limit also keeps the
daily backup small: at most about 40 KB per person for scores, and usually far less.

Clerk is only the login. The key is the account's **verified** email (the primary address when
verified, else the first verified one; the same email that decides access), so state follows the
person across Clerk applications (one per custom domain later) and survives a new Clerk user id.
Changing the primary email to a different address starts a new, empty state for the new address.

Without Redis (local development, unit tests, e2e) everything stays in the Clerk user's
`privateMetadata`, exactly as before. Accounts without any verified email also stay on Clerk
metadata (they can't open courses anyway).

### Preview deployments

A Vercel deployment that isn't Production (Preview, Development) gets **no Redis** unless
`REDIS_NON_PRODUCTION_HOST` is set there to the host of the Redis it was given (for example
`my-preview-db-12345.upstash.io`). The Upstash Marketplace integration connects every environment to
the same database by default; without this check a Preview of any branch could read and change every
student's state. To use Redis in Preview, connect a separate Upstash database to the Preview
environment and set `REDIS_NON_PRODUCTION_HOST` to its host (Preview only). Without it, Preview keeps
state in Clerk metadata and the other Redis features are off, as in local development. The check is
in [`lib/redis-env.ts`](../lib/redis-env.ts); every Redis client takes its credentials from there.

## Moving from Clerk metadata

Nothing to run. The first time a person's state is read or written, their Clerk `privateMetadata`
fields are copied into Redis (never overwriting what Redis already has), and the Clerk user id is
recorded in `migrated`. A daily sweep (the backup job below, and the pages that list everyone) does
the same for everyone who hasn't come back yet. The Clerk metadata is **not deleted**: to roll back,
remove the Redis variables and redeploy; the site then reads Clerk again, as it was at the switch
(anything saved after the switch is only in Redis and in the backup).

A second Clerk account with the same email (another Clerk application, later) is merged without
overwriting anything: keys Redis lacks are added; for payments, paid and refunded checkouts of both
are kept. The log line says how many fields were merged, never the email.

## When Redis fails

- **Reading** (course pages, dashboard, reports): the page falls back to the Clerk copy (possibly
  out of date) and the owner gets an alert. Zoom join links and the Telegram bot don't fall back:
  without the live payment state, no personal Zoom link is shown ("try again"), and the bot asks
  the student to try again.
- **Saving** progress, a self-test score, the Telegram link or referral clicks: the save fails the
  way it always could (the student sees the usual error and can retry); the owner gets an alert.
- **The last opened page** (`lastPages`) is only a bookmark, written after the page is sent: a failed
  save is logged and nothing else happens. **Continue** then leads to the page stored before, or to
  the first page not done.
- **Payments**: for a refund, and for a payment for a course with Zoom registration (or one whose `offering.yaml` has a mistake), the Stripe
  webhook fails (non-2xx), so Stripe retries it; nothing is lost silently. The Zoom registration of
  the email the buyer paid with is still cancelled (fail closed), unless the deployed records show
  another way in; the account's other addresses and the household members follow with the retry. A payment for a course without Zoom registration and a
  credit enrollment aren't retried: access doesn't depend on this record. The owner gets an alert
  either way.
- **Card disputes**: when the state can't be saved, the webhook fails and Stripe retries it. A dispute
  may be won, so no Zoom registration is cancelled without the note that brings it back.
- **The note of a cancelled Zoom registration** (`zoomPayments`, `cancelled`), after a refund or closed
  access: the cancellation goes ahead without it, no student sees an error, and the owner gets an alert. If that student gets access
  back, the host may have to approve them in Zoom once
  ([content-layout.md](content-layout.md#live-sessions)).
- **The note of an owner's change of access** (`zoomPayments`, `closedAt`): the change itself is saved without
  it, no student sees an error, and the alert says what can happen in a course with Zoom registration.
- **The copy from Clerk for a list of everyone** (self-test results, Telegram): the list may lack those
  accounts, and the owner gets an alert. The next list or daily backup tries again.

Alerts ([alerts.md](alerts.md)) carry the error, never an email, at most once an hour per kind on
a server.

Concurrent saves don't overwrite each other: every write is a compare-and-set (a small Lua script)
of the field it changes, retried when another write came in between. A payment is recorded once
even when Stripe delivers the same event twice at the same moment.

## Daily backup

`/api/cron/user-state-backup` runs every day at 03:45 UTC ([`vercel.json`](../vercel.json); needs
`CRON_SECRET`, like the other schedules). It first migrates anyone not yet in Redis, then writes one
dated file per customer into that customer's **private** users repository (the source with
`enrollments:` in [`config/sources.yaml`](../config/sources.yaml), with the same token as enrollment
records), on a branch of its own, **`student-log`**:

```
<customer>/user-state/2027-03-14.json     one file a day, for the last 7 days
<customer>/course-log/2027-03-14.json     the course logs (course-log.md), the same way
```

- **It never starts a deploy.** The build clones the branch the source is built from, and the redeploy
  check compares only that branch's head ([content-sources.md](content-sources.md#batched-deploys-enrollments-students-content)).
- **The branch has one commit, replaced each day.** What is deleted from Redis leaves the branch within 7
  days (at most 30, see the next point) and stays in no history. GitHub can keep a replaced commit for some
  time, reachable only by its exact id.
- **Seven days, not one,** so an emptied Redis can't overwrite the only good copy. A copy that is much
  smaller than one still kept is alerted ([alerts.md](alerts.md)) every day. While that lasts, the last good
  copy stays beyond the 7 days, until the size recovers (say, after a restore) or for 30 days at most. If the
  drop was on purpose, delete the larger files from the branch and the alert stops.
- **Course logs that were due to be deleted are no loss:** when a copy of them is much smaller, the job reads
  the older ones and compares without the logs whose year is over, so a class whose logs expire together
  raises no alert.
- **What it refuses** ([`lib/log-branch.ts`](../lib/log-branch.ts)): a repository that isn't private, a
  `student-log` that is the default branch or the `ref:` of any source, and a branch that holds any
  other file. Nothing is written then and the owner gets an alert. Don't put anything else on that branch.
- A `dir:` source gets the same files in its `student-log/` folder.

Until December 2026 the backup was one file, `user-state/backup.json`, on the default branch, and each
change of it started a deploy. The last one stays there, no longer updated; delete it whenever you like.

Between the two steps the job sets when each course log is deleted ([course-log.md](course-log.md#when-it-is-deleted)).

Each customer's file holds only that customer's part ([`lib/user-state-backup.ts`](../lib/user-state-backup.ts)):

- `progress`, `selftests`, `lastPages`, `zoomPayments`, `referrals`: only the customer's offerings;
- `telegram`: only for people in a group of one of the customer's offerings, with only those groups;
- people with nothing for the customer are left out.

```json
{
  "version": 1,
  "customer": "acme",
  "people": [
    { "email": "student@example.com", "progress": { "acme-course": { "lesson-01": 1 } } }
  ]
}
```

The job's response and logs have counts only. A failed customer (no token, GitHub error, a public
repository) is alerted and retried the next day.

## Restoring

The day you choose brings back both the student state and the course logs of that day.

To put a backup back into Redis (a new Redis database, or data lost):

1. In your shell (never commit them): the Redis variables of the target database, and the token that
   `enrollments: tokenEnv` names for this customer.
2. List the copies on the branch, choose a day from before the loss, and restore it:

   ```sh
   npx tsx scripts/restore-user-state.ts --customer acme
   npx tsx scripts/restore-user-state.ts --customer acme --day 2027-03-14 --dry-run
   npx tsx scripts/restore-user-state.ts --customer acme --day 2027-03-14
   ```

A downloaded file works too, also an old `user-state/backup.json` (any version from the default
branch's history): `npx tsx scripts/restore-user-state.ts backup.json`.

Restoring never overwrites what Redis has (same merge as the migration), so it can be run twice or
for each customer's file in turn. Each entry also lists `migratedClerkIds`, the Clerk accounts
already copied into Redis; the restore marks them first, so their older Clerk metadata is never
copied over the restored state. It prints counts only. In code: `restoreUserState` in
[`lib/user-state-backup.ts`](../lib/user-state-backup.ts).
