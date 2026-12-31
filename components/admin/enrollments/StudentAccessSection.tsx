import { Person } from "@/components/admin/Person";
import { changeAccessAction } from "@/lib/access-actions";
import { accessChangeText, type AccessChangeRow } from "@/lib/access-change-rows";
import { ACCESS_MESSAGES, WELCOME_MESSAGES } from "@/lib/admin-messages";
import type { PersonNames } from "@/lib/person-names";

/** Gives, closes or moves one student's access (lib/access-actions.ts). */
function AccessForm({ offering }: { offering: string }) {
  return (
    <form action={changeAccessAction} className="mt-3 grid max-w-xl gap-2 rounded-xl border border-zinc-200 bg-white p-4 text-sm" data-access-form>
      <input type="hidden" name="offering" value={offering} />
      <label className="grid gap-1">
        <span className="text-zinc-700">Student&apos;s email (the one they sign in with)</span>
        <input name="email" type="email" required className="rounded border border-zinc-300 px-2 py-1" />
      </label>
      <fieldset className="grid gap-1">
        <legend className="text-zinc-700">Change</legend>
        <label className="flex flex-wrap items-center gap-2">
          <input type="radio" name="change" value="grant" defaultChecked /> Give access (add or extend), last day:
          <input name="until" type="date" className="w-44 rounded border border-zinc-300 px-2 py-1" />
          <span className="text-xs text-zinc-500">empty: no end</span>
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="change" value="end" /> Close access now
        </label>
        <label className="flex flex-wrap items-center gap-2">
          <input type="radio" name="change" value="move" /> Move access to the email:
          <input name="to" type="email" className="w-64 rounded border border-zinc-300 px-2 py-1" />
        </label>
      </fieldset>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="welcome" defaultChecked className="mt-1" />
        <span>
          Send the welcome email (the same one a buyer gets: link to the course, how to sign in, next live session). For
          &ldquo;Give access&rdquo; it goes to the email above, for &ldquo;Move&rdquo; to the new email. Untick it when you only extend
          access.
        </span>
      </label>
      <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
        Save change
      </button>
    </form>
  );
}

function AccessChangeList({ rows, names }: { rows: readonly AccessChangeRow[]; names: PersonNames }) {
  return (
    <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-access-changes>
      {rows.map(({ change: c, accessNow }) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <Person email={c.email} names={names} className="text-zinc-900" />
          <span className="text-zinc-600">
            {accessChangeText(c)}
            {c.action === "grant" ? (c.until ? ` until ${c.until}` : ", no end") : ""} · {c.at.slice(0, 10)} by {c.by}
            {accessNow !== null ? ` · now: ${accessNow}` : " · replaced by a later change"}
          </span>
        </li>
      ))}
    </ul>
  );
}

type Props = {
  offering: string;
  /** Owners' changes for this course, newest first. */
  rows: readonly AccessChangeRow[];
  names: PersonNames;
  /** Access can be changed here (there is somewhere to record it). */
  writable: boolean;
  /** `?access=`: the result of the form, and `?welcome=`: of the welcome email it sent. */
  result?: string;
  welcomeResult?: string;
};

/** One student's access by hand: the result of the last change, the form, and every change so far. */
export function StudentAccessSection({ offering, rows, names, writable, result, welcomeResult }: Props) {
  return (
    <section id="access" className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">Student access</h2>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        Add a student without payment, extend or shorten their access, close it, or move it to another email (when they want to sign in
        with a different address). The latest change for an email wins over their payment, household place or <code>students.yaml</code>{" "}
        row; if they pay again later, that payment counts as usual. Closing access doesn&apos;t refund anything: refund in Stripe if needed.
      </p>
      {result && ACCESS_MESSAGES[result] ? (
        <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">
          {ACCESS_MESSAGES[result]}
          {welcomeResult && WELCOME_MESSAGES[welcomeResult] ? ` ${WELCOME_MESSAGES[welcomeResult]}` : ""}
        </p>
      ) : null}
      {writable ? <AccessForm offering={offering} /> : null}
      {rows.length ? <AccessChangeList rows={rows} names={names} /> : null}
    </section>
  );
}
