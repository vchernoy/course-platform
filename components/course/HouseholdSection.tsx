import { requestHouseholdMemberAction } from "@/lib/household-actions";
import { householdProblemText, RELATION_LABEL, RELATIONS, type Household } from "@/lib/household";

/** What happened after the form was sent (?household=…), as a message for the payer. */
function resultMessage(result: string | undefined): { tone: "ok" | "error"; text: string } | null {
  if (!result) return null;
  if (result === "sent") return { tone: "ok", text: "Request sent. We'll review it and email them when they can sign in. It shows here in a few minutes." };
  if (result === "confirm") return { tone: "error", text: "Please confirm that you live in one household." };
  const problem = householdProblemText(result);
  if (problem) return { tone: "error", text: problem };
  return { tone: "error", text: "Something went wrong. Please try again, or reply to your welcome email." };
}

/**
 * "Household members" on the course page (#96) and its Help page (#98), for the payer only: who is
 * already covered, what is pending, and the request form while seats remain. `onHelpPage`: the form
 * comes back to the Help page, where this is a section of its own (h2).
 */
export function HouseholdSection({ offering, seats, household, result, onHelpPage = false }: { offering: string; seats: number; household: Household | undefined; result?: string; onHelpPage?: boolean }) {
  const Heading = onHelpPage ? "h2" : "h3";
  const members = household?.members ?? [];
  const pending = household?.pending ?? [];
  const free = seats - members.length - pending.length;
  const message = resultMessage(result);
  return (
    <div id="household" className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" data-household>
      <Heading className={onHelpPage ? "text-lg font-semibold text-zinc-900" : "text-sm font-semibold uppercase tracking-wide text-zinc-500"}>Household members</Heading>
      <p className="mt-2 text-sm text-zinc-600">
        Your payment covers {seats === 1 ? "one more person" : `${seats} more people`} in your household: a spouse or partner, a child or a parent.
      </p>
      {message ? (
        <p role="status" className={`mt-3 rounded-lg px-3 py-2 text-sm ${message.tone === "ok" ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
          {message.text}
        </p>
      ) : null}
      {members.length || pending.length ? (
        <ul className="mt-3 space-y-1 text-sm text-zinc-800">
          {members.map((m) => (
            <li key={m.email}>
              {m.email} · {RELATION_LABEL[m.relation]} · <span className="text-emerald-700">has access</span>
            </li>
          ))}
          {pending.map((p) => (
            <li key={p.email}>
              {p.email} · {RELATION_LABEL[p.relation]} · <span className="text-zinc-500">waiting for approval</span>
            </li>
          ))}
        </ul>
      ) : null}
      {free > 0 ? (
        <form action={requestHouseholdMemberAction} className="mt-4 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="offering" value={offering} />
          {onHelpPage ? <input type="hidden" name="return" value="help" /> : null}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-700">Who is it?</span>
            <select name="relation" required defaultValue="" className="rounded-lg border border-zinc-300 px-3 py-2 text-zinc-900">
              <option value="" disabled>
                Choose…
              </option>
              {RELATIONS.map((r) => (
                <option key={r} value={r}>
                  {RELATION_LABEL[r]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-700">Their email (they&apos;ll sign in with it)</span>
            <input type="email" name="email" required maxLength={254} autoComplete="off" className="rounded-lg border border-zinc-300 px-3 py-2 text-zinc-900" />
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-700 sm:col-span-2">
            <input type="checkbox" name="household" value="yes" required className="mt-1" />
            <span>We live in one household.</span>
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
              Ask to add them
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
