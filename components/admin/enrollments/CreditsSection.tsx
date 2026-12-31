import { Person } from "@/components/admin/Person";
import { CREDIT_MESSAGES } from "@/lib/admin-messages";
import { giveCreditAction } from "@/lib/credit-actions";
import type { Credit } from "@/lib/credits";
import { moneyText } from "@/lib/money-text";
import type { PersonNames } from "@/lib/person-names";

/** Gives one person a credit (lib/credit-actions.ts). */
function CreditForm({ offering }: { offering: string }) {
  return (
    <form action={giveCreditAction} className="mt-3 grid max-w-xl gap-2 rounded-xl border border-zinc-200 bg-white p-4 text-sm">
      <input type="hidden" name="offering" value={offering} />
      <label className="grid gap-1">
        <span className="text-zinc-700">Student&apos;s email (the one they sign in with)</span>
        <input name="email" type="email" required className="rounded border border-zinc-300 px-2 py-1" />
      </label>
      <fieldset className="grid gap-1">
        <legend className="text-zinc-700">Credit</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="kind" value="full" defaultChecked /> A free seat (the full price of the class they choose)
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="kind" value="amount" /> An amount: <input name="amount" inputMode="decimal" placeholder="400" className="w-24 rounded border border-zinc-300 px-2 py-1" />
        </label>
      </fieldset>
      <label className="grid gap-1">
        <span className="text-zinc-700">For which courses</span>
        <input name="for" defaultValue="all" className="rounded border border-zinc-300 px-2 py-1" />
        <span className="text-xs text-zinc-500">&ldquo;all&rdquo; for any course of this site (also future ones), or course slugs separated by commas</span>
      </label>
      <label className="grid gap-1">
        <span className="text-zinc-700">Last day it can be used (optional)</span>
        <input name="until" type="date" className="w-44 rounded border border-zinc-300 px-2 py-1" />
      </label>
      <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
        Give credit
      </button>
    </form>
  );
}

function CreditList({ credits, used, names }: Pick<Props, "credits" | "used" | "names">) {
  return (
    <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-credits>
      {credits.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <Person email={c.email} names={names} className="text-zinc-900" />
          <span className="text-zinc-600">
            {c.percent !== undefined ? (c.percent === 100 ? "free seat" : `${c.percent}%`) : moneyText(c.amount, c.currency)} ·{" "}
            {c.offerings === "all" ? "any course" : c.offerings.join(", ")}
            {c.until ? ` · until ${c.until}` : ""} · given {c.createdAt.slice(0, 10)} · {used.has(c.id) ? "used" : "not used yet"}
          </span>
        </li>
      ))}
    </ul>
  );
}

type Props = {
  offering: string;
  /** Credits given for this course, newest first. */
  credits: readonly Credit[];
  /** Ids of the credits already used. */
  used: ReadonlySet<string>;
  names: PersonNames;
  /** Credits can be given here (there is somewhere to record them). */
  writable: boolean;
  /** `?credit=`: the result of the form. */
  result?: string;
};

/** Credits for a later class: the result of the last form, the form, and the credits given so far. */
export function CreditsSection({ offering, credits, used, names, writable, result }: Props) {
  return (
    <section id="credits" className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">Credits for a later class ({credits.length})</h2>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        Instead of a refund: a credit belongs to one email and comes off that person&apos;s price once, automatically, after other
        discounts. If it covers the whole price, they enroll without paying. A referral reward for their purchase stays.
      </p>
      {result && CREDIT_MESSAGES[result] ? (
        <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{CREDIT_MESSAGES[result]}</p>
      ) : null}
      {writable ? <CreditForm offering={offering} /> : null}
      {credits.length ? <CreditList credits={credits} used={used} names={names} /> : null}
    </section>
  );
}
