import type { EndedRewardNote } from "@/components/admin/AdminHousehold";
import { PaymentRow } from "@/components/admin/enrollments/PaymentRow";
import { changeAfterPayment } from "@/lib/access-change-rows";
import type { AccessChange } from "@/lib/access-changes";
import type { PaidRow } from "@/lib/enrollments-report";
import type { PersonNames } from "@/lib/person-names";

/** Above the table: payments with an open dispute, and buyers who paid more than once. */
function PaymentNotices({ disputed, repeatBuyers }: { disputed: number; repeatBuyers: number }) {
  return (
    <>
      {disputed ? (
        <p className="mt-3 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-disputed-payments>
          {disputed === 1 ? "One payment is" : `${disputed} payments are`} disputed (marked below): the buyer asked their bank for the money
          back. Access from it is paused, for its household too, and comes back by itself if you win. Answer or accept the dispute in
          Stripe. To let the buyer in meanwhile, give them access by hand below.
        </p>
      ) : null}
      {repeatBuyers ? (
        <p className="mt-3 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-repeat-payments>
          {repeatBuyers === 1 ? "One buyer has" : `${repeatBuyers} buyers have`} paid for this course more than once
          (marked below). Refund the extra payment in Stripe, or give a credit for a later class.
        </p>
      ) : null}
    </>
  );
}

type Props = {
  offering: string;
  payments: readonly PaidRow[];
  /** Payments with an open dispute. */
  disputed: number;
  /** Buyers with more than one active payment. */
  repeatBuyers: number;
  /** How many household members a payment covers. */
  seats: number;
  names: PersonNames;
  /** Per checkout session id, what approving its household requests ends (lib/household-ended-rewards.ts). */
  endsRewards: ReadonlyMap<string, ReadonlyMap<string, readonly EndedRewardNote[]>>;
  /** Owners' access changes, from latestAccessChanges(). */
  latestChanges: ReadonlyMap<string, AccessChange>;
};

/** Every payment for the course, newest first, with its household. */
export function PaymentsSection({ offering, payments, disputed, repeatBuyers, seats, names, endsRewards, latestChanges }: Props) {
  return (
    <section className="mt-10">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-lg font-semibold text-zinc-900">Payments ({payments.length})</h2>
        {payments.length ? (
          <a href={`/admin/offerings/${offering}/enrollments/csv`} className="text-sm font-medium text-zinc-700 underline-offset-2 hover:underline">
            Download CSV
          </a>
        ) : null}
      </div>
      <PaymentNotices disputed={disputed} repeatBuyers={repeatBuyers} />
      {payments.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-600">No payments yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
          <table className="min-w-full text-left text-sm" data-enrollments="paid">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                {["Buyer", "Paid", "Amount", "Discounts", "Access until", "Status"].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {payments.map((r) => (
                <PaymentRow
                  key={r.stripeSession}
                  offering={offering}
                  payment={r}
                  seats={seats}
                  names={names}
                  endsRewards={endsRewards.get(r.stripeSession)}
                  change={changeAfterPayment(latestChanges, r, offering)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
