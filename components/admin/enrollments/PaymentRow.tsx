import { AdminHousehold, type EndedRewardNote } from "@/components/admin/AdminHousehold";
import { StatusBadge } from "@/components/admin/enrollments/StatusBadge";
import type { AccessChange } from "@/lib/access-changes";
import type { PaidRow } from "@/lib/enrollments-report";
import { moneyText } from "@/lib/money-text";
import { nameOf, type PersonNames } from "@/lib/person-names";

/** The status cell: the badge, a repeat payment, the refund, the dispute, and an owner's later change of access. */
function PaymentStatus({ payment: r, change: c }: { payment: PaidRow; change?: AccessChange }) {
  return (
    <>
      <StatusBadge status={r.status} />
      {r.paidTimes ? (
        <div className="mt-1 text-xs font-medium text-amber-800">Paid {r.paidTimes === 2 ? "twice" : `${r.paidTimes} times`}</div>
      ) : null}
      {r.refundedAt ? <div className="mt-1 text-xs">{r.refundedAt.slice(0, 10)}</div> : null}
      {r.dispute ? (
        <div className="mt-1 text-xs" data-dispute>
          {r.status === "disputed" ? `Access paused since ${r.dispute.since.slice(0, 10)}` : "Dispute lost"}
          <br />
          {r.dispute.id}
        </div>
      ) : null}
      {c ? (
        <div className="mt-1 text-xs font-medium text-zinc-700" data-access-changed>
          Owner {c.action === "end" ? "closed access" : `set access${c.until ? ` until ${c.until}` : ", no end"}`} {c.at.slice(0, 10)}
        </div>
      ) : null}
    </>
  );
}

type Props = {
  offering: string;
  payment: PaidRow;
  /** How many household members a payment covers. */
  seats: number;
  names: PersonNames;
  /** Per pending household request (email): the referral rewards approving it ends. */
  endsRewards?: ReadonlyMap<string, readonly EndedRewardNote[]>;
  /** An owner's change of the buyer's access after this payment. */
  change?: AccessChange;
};

/** One payment: who, when, how much, its discounts, its household and its status. */
export function PaymentRow({ offering, payment: r, seats, names, endsRewards, change }: Props) {
  return (
    <tr className={r.status === "refunded" ? "text-zinc-500" : ""}>
      <td className="px-3 py-2">
        <div className="font-medium text-zinc-900">{r.email}</div>
        {(r.name ?? nameOf(names, r.email)) ? <div className="text-xs text-zinc-500">{r.name ?? nameOf(names, r.email)}</div> : null}
        <AdminHousehold offering={offering} row={r} seats={seats} names={names} endsRewards={endsRewards} />
      </td>
      <td className="whitespace-nowrap px-3 py-2">{r.paidAt.slice(0, 10)}</td>
      <td className="whitespace-nowrap px-3 py-2">
        {moneyText(r.amount, r.currency)}
        {r.listAmount !== undefined && r.listAmount !== r.amount ? (
          <span className="ml-1 text-xs text-zinc-500 line-through">{moneyText(r.listAmount, r.currency)}</span>
        ) : null}
      </td>
      <td className="px-3 py-2 text-xs">
        {r.discounts.length ? r.discounts.join(", ") : "—"}
        {r.codes.length ? <div className="text-zinc-500">codes: {r.codes.join(", ")}</div> : null}
      </td>
      <td className="whitespace-nowrap px-3 py-2">{r.until ?? "no end"}</td>
      <td className="whitespace-nowrap px-3 py-2">
        <PaymentStatus payment={r} change={change} />
      </td>
    </tr>
  );
}
