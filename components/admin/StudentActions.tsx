"use client";

import { changeAccessAction, resendWelcomeAction } from "@/lib/access-actions";
import { giveCreditAction } from "@/lib/credit-actions";
import { createDiscountCodeAction } from "@/lib/discount-code-actions";
import { decideHouseholdAction } from "@/lib/household-actions";
import type { RosterRow } from "@/lib/roster";
import { mailingCsv, PAST_COURSE } from "@/lib/roster-filter";

/** At most this many emails in one personal discount (lib/discount-code-actions.ts). */
export const BULK_DISCOUNT_MAX = 50;

export type StudentActionsProps = {
  selected: RosterRow[];
  /** Emails unsubscribed from the old list on any of their rows, not only the selected ones. */
  unsubscribed: ReadonlySet<string>;
  /** Every row of the roster by email, so one person's access and payments don't depend on which of their rows is ticked. */
  rowsByEmail: ReadonlyMap<string, readonly RosterRow[]>;
  /** The course of this page: every action is for it (or, where offered, for all courses). */
  current: string;
  currentTitle: string;
  currency: string;
  /** The table's filters (query string), so the page comes back to the same view. */
  view: string;
  /** Whether changes can be saved (a writable enrollments source). */
  writable: boolean;
  /** Household relations and their labels; empty when the course has no household places. */
  relations: { value: string; label: string }[];
  /** The address part of each student's course record page (lib/course-log.ts personId), for this course. */
  recordIds?: Readonly<Record<string, string>>;
  onClear: () => void;
};

const input = "rounded border border-zinc-300 px-2 py-1";
const button = "rounded bg-zinc-900 px-3 py-1 font-medium text-white hover:bg-zinc-700";

function Hidden({ offering, view, email }: { offering: string; view: string; email?: string }) {
  return (
    <>
      <input type="hidden" name="offering" value={offering} />
      <input type="hidden" name="return" value="students" />
      <input type="hidden" name="view" value={view} />
      {email ? <input type="hidden" name="email" value={email} /> : null}
    </>
  );
}

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="rounded-lg border border-zinc-200 bg-white px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-zinc-900">{title}</summary>
      <div className="mt-2 text-sm">{children}</div>
    </details>
  );
}

function stripeSearch(session: string): string {
  const test = session.startsWith("cs_test_");
  return `https://dashboard.stripe.com/${test ? "test/" : ""}search?query=${encodeURIComponent(session)}`;
}

/** A personal discount (no code) for the given emails, for this course or all courses. */
function DiscountForm({ emails, current, currency, view }: { emails: string[]; current: string; currency: string; view: string }) {
  return (
    <form action={createDiscountCodeAction} className="grid gap-2" data-action-discount>
      <Hidden offering={current} view={view} />
      <input type="hidden" name="who" value="emails" />
      <input type="hidden" name="emails" value={emails.join(", ")} />
      <input type="hidden" name="maxUsesPerUser" value="1" />
      <span className="flex flex-wrap items-center gap-3">
        <input name="value" inputMode="decimal" required placeholder="15" aria-label="Discount" className={`w-20 ${input}`} />
        <label className="flex items-center gap-1">
          <input type="radio" name="kind" value="percent" defaultChecked /> % off
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="kind" value="amount" /> {currency.toUpperCase()} off
        </label>
      </span>
      <span className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1">
          <input type="radio" name="for" value="this" defaultChecked /> This course
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="for" value="all" /> All courses
        </label>
        <label className="flex items-center gap-2">
          Last day <input name="until" type="date" className={`w-40 ${input}`} />
        </label>
      </span>
      <input name="label" maxLength={80} placeholder="Name they see next to the price (optional)" className={input} />
      <span className="text-xs text-zinc-500">
        Applies by itself when {emails.length === 1 ? "they buy" : "one of them buys"} while signed in with this email, once per person. Tell
        them yourself; the platform doesn&apos;t email about discounts.
      </span>
      <button type="submit" className={`justify-self-start ${button}`}>
        Save discount{emails.length > 1 ? ` for ${emails.length}` : ""}
      </button>
    </form>
  );
}

/**
 * Actions for the rows selected in the Students table (#167): the same forms as on the Enrollments
 * page, filled in for these people, coming back to the table afterwards. One person: access, the
 * welcome email, a household member, a credit, a personal discount, and their payments in Stripe for
 * a refund. Several: a personal discount for all of them, or their emails as a CSV for a mailing list.
 */
export function StudentActions({ selected, unsubscribed, rowsByEmail, current, currentTitle, currency, view, writable, relations, recordIds, onClear }: StudentActionsProps) {
  const emails = [...new Set(selected.map((r) => r.email))];
  const one = emails.length === 1 ? emails[0]! : null;
  const theirs = one ? rowsByEmail.get(one) ?? selected : [];
  const rowHere = theirs.find((r) => r.offering === current);
  const activeHere = rowHere?.status === "active";
  const sessions = one ? theirs.flatMap((r) => (r.offering === PAST_COURSE ? [] : r.sessions ?? []).map((s) => ({ s, offering: r.offering }))) : [];

  const downloadMailing = () => {
    const { csv } = mailingCsv(selected, unsubscribed);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${current}-mailing-list.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const mailing = mailingCsv(selected, unsubscribed);

  return (
    <section aria-label="Actions for the selected students" className="mt-3 rounded-xl border border-zinc-300 bg-zinc-50 p-3" data-student-actions>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-zinc-900">
          {one ? (
            <>
              <span className="font-medium">{one}</span>
              {rowHere ? ` · ${currentTitle}: ${rowHere.status === "disputed" ? "access paused, the payment is disputed" : rowHere.status}` : ` · no access to ${currentTitle} yet`}
            </>
          ) : (
            <span className="font-medium">{emails.length} people selected</span>
          )}
        </p>
        <button type="button" onClick={onClear} className="text-xs text-zinc-600 underline-offset-2 hover:underline">
          Clear selection
        </button>
      </div>
      {!writable ? <p className="mt-2 text-sm text-amber-800">Changes can&apos;t be saved right now (no writable enrollments source).</p> : null}

      <div className="mt-2 grid gap-2">
        {one && writable ? (
          <>
            <Box title={activeHere ? "Extend access" : "Give access"}>
              <form action={changeAccessAction} className="grid gap-2" data-action-access>
                <Hidden offering={current} view={view} email={one} />
                <input type="hidden" name="change" value="grant" />
                <label className="flex flex-wrap items-center gap-2">
                  {currentTitle}, last day: <input name="until" type="date" className={`w-44 ${input}`} />
                  <span className="text-xs text-zinc-500">empty: no end</span>
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="welcome" defaultChecked={!activeHere} /> Send the welcome email
                </label>
                <button type="submit" className={`justify-self-start ${button}`}>
                  {activeHere ? "Extend" : "Give access"}
                </button>
              </form>
            </Box>
            {activeHere ? (
              <Box title="Send the welcome email again">
                <form action={resendWelcomeAction} className="flex flex-wrap items-center gap-2" data-action-welcome>
                  <Hidden offering={current} view={view} email={one} />
                  <span className="text-zinc-700">The same email a buyer gets: link to the course, how to sign in, next live session.</span>
                  <button type="submit" className={button}>
                    Send
                  </button>
                </form>
              </Box>
            ) : null}
            {activeHere && relations.length && !rowHere?.householdOf ? (
              <Box title="Add a household member">
                <form action={decideHouseholdAction} className="flex flex-wrap items-center gap-2" data-action-household>
                  <Hidden offering={current} view={view} />
                  <input type="hidden" name="kind" value="add-host" />
                  <input type="hidden" name="host" value={one} />
                  <select name="relation" required defaultValue="" aria-label="Relation" className={input}>
                    <option value="" disabled>
                      Who…
                    </option>
                    {relations.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  <input type="email" name="email" required placeholder="member's email" aria-label="Member's email" className={input} />
                  <button type="submit" className={button}>
                    Add
                  </button>
                  <span className="w-full text-xs text-zinc-500">They get this student&apos;s access to {currentTitle}, with the same last day, and the welcome email.</span>
                </form>
              </Box>
            ) : null}
            <Box title="Give a credit for a later class">
              <form action={giveCreditAction} className="grid gap-2" data-action-credit>
                <Hidden offering={current} view={view} email={one} />
                <label className="flex items-center gap-2">
                  <input type="radio" name="kind" value="full" defaultChecked /> A free seat
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="kind" value="amount" /> An amount:
                  <input name="amount" inputMode="decimal" placeholder="400" aria-label="Credit amount" className={`w-24 ${input}`} />
                </label>
                <label className="flex items-center gap-2">
                  For <input name="for" defaultValue="all" aria-label="For which courses" className={`w-48 ${input}`} />
                  <span className="text-xs text-zinc-500">&ldquo;all&rdquo; or course slugs</span>
                </label>
                <label className="flex items-center gap-2">
                  Last day it can be used <input name="until" type="date" className={`w-44 ${input}`} />
                </label>
                <button type="submit" className={`justify-self-start ${button}`}>
                  Give credit
                </button>
              </form>
            </Box>
          </>
        ) : null}

        {writable && emails.length <= BULK_DISCOUNT_MAX ? (
          <Box title={one ? "Personal discount" : `Personal discount for these ${emails.length}`}>
            <DiscountForm emails={emails} current={current} currency={currency} view={view} />
          </Box>
        ) : writable ? (
          <p className="text-sm text-zinc-600">A personal discount works for at most {BULK_DISCOUNT_MAX} people at once; select fewer, or make a group in discounts.yaml.</p>
        ) : null}

        {one && recordIds && Object.hasOwn(recordIds, one) ? (
          <Box title="Course record">
            <a href={`/admin/offerings/${current}/students/${recordIds[one]}`} className="underline underline-offset-2" data-course-record-link>
              Open the course record
            </a>
            <p className="mt-1 text-xs text-zinc-500">
              Payment, access, a dated list of what they opened in {currentTitle}, self-tests and messages, on one page to print, for example for a payment dispute.
            </p>
          </Box>
        ) : null}
        {one ? (
          <Box title="Refund">
            {sessions.length ? (
              <ul className="space-y-1">
                {sessions.map(({ s, offering }) => (
                  <li key={s}>
                    <a href={stripeSearch(s)} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" data-stripe-link>
                      Open the payment in Stripe
                    </a>
                    <span className="text-xs text-zinc-500"> · {offering}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-zinc-600">No payment through this platform to refund.</p>
            )}
            <p className="mt-1 text-xs text-zinc-500">
              Refund in Stripe; the platform then closes their access by itself. To close access without a refund, use Enrollments.
            </p>
          </Box>
        ) : null}

        <Box title={`Emails for a mailing list (${mailing.count})`}>
          <p className="text-zinc-700">
            A CSV (email, first name) to import into Kit or another mailing list.
            {mailing.skipped ? ` ${mailing.skipped} who unsubscribed from the old list are left out.` : ""} Import only people who agreed to get your emails.
          </p>
          <button type="button" onClick={downloadMailing} className="mt-2 rounded border border-zinc-300 bg-white px-3 py-1 hover:bg-zinc-50" data-action-mailing>
            Download CSV
          </button>
        </Box>
      </div>
    </section>
  );
}
