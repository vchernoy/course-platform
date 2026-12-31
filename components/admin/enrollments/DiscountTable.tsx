import { Person } from "@/components/admin/Person";
import { stopDiscountCodeAction } from "@/lib/discount-code-actions";
import { discountDates, discountValue, type DiscountRow } from "@/lib/discount-rows";
import type { DiscountWho } from "@/lib/discounts";
import type { PersonNames } from "@/lib/person-names";

/** Who can use a discount: everyone, or the listed people and groups. */
function DiscountBuyers({ who, names }: { who: DiscountWho; names: PersonNames }) {
  if (who.everyone) return "everyone";
  const buyers = [...who.emails.map((e) => <Person key={e} email={e} names={names} />), ...who.groups.map((g) => `group ${g}`)];
  return buyers.map((w, i) => <span key={i}>{i ? ", " : null}{w}</span>);
}

function StopDiscountForm({ offering, id }: { offering: string; id: string }) {
  return (
    <form action={stopDiscountCodeAction}>
      <input type="hidden" name="offering" value={offering} />
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="rounded border border-zinc-300 px-2 py-0.5 text-xs hover:bg-zinc-100">
        Stop
      </button>
    </form>
  );
}

type Props = {
  offering: string;
  /** The course's currency, for fixed amounts off. */
  currency: string;
  names: PersonNames;
  /** Discounts made here can be stopped (there is somewhere to record it). */
  writable: boolean;
};

function DiscountTableRow({ offering, currency, names, writable, row }: Props & { row: DiscountRow }) {
  const { rule: d, admin, uses, status } = row;
  return (
    <tr className="align-top">
      <td className="px-3 py-1">
        {d.code ? <span className="font-mono text-zinc-900">{d.code}</span> : <span className="text-zinc-600">automatic</span>}
        {d.label !== d.id ? <div className="text-xs text-zinc-500">{d.label}</div> : null}
        {d.code ? <div className="text-xs text-zinc-500">/p/{offering}?code={d.code}</div> : null}
      </td>
      <td className="px-3 py-1">{discountValue(d, currency)}</td>
      <td className="max-w-xs px-3 py-1 text-zinc-700">
        <DiscountBuyers who={d.who} names={names} />
        {d.offerings === "all" ? " · all courses" : d.offerings.length > 1 ? ` · ${d.offerings.length} courses` : ""}
      </td>
      <td className="px-3 py-1 text-zinc-600">{discountDates(d)}</td>
      <td className="px-3 py-1">
        {uses}
        {d.maxUses !== undefined ? ` of ${d.maxUses}` : ""}
        {d.maxUsesPerUser !== undefined ? <div className="text-xs text-zinc-500">{d.maxUsesPerUser} per person</div> : null}
      </td>
      <td className="px-3 py-1">{status}</td>
      <td className="px-3 py-1 text-xs text-zinc-500">{admin ? `${admin.createdAt.slice(0, 10)} by ${admin.by}` : "discounts.yaml"}</td>
      <td className="px-3 py-1">
        {admin && writable && status !== "stopped" && status !== "ended" ? <StopDiscountForm offering={offering} id={d.id} /> : null}
      </td>
    </tr>
  );
}

/** Every discount that can apply to the course (lib/discount-rows.ts), with its uses and status now. */
export function DiscountTable({ rows, ...props }: Props & { rows: readonly DiscountRow[] }) {
  return (
    <table className="mt-3 text-sm" data-discounts>
      <thead className="text-xs uppercase tracking-wide text-zinc-500">
        <tr>
          {["Code", "Discount", "For", "Dates", "Uses", "Status", "Made", ""].map((h, i) => (
            <th key={i} className="px-3 py-1 text-left font-medium">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <DiscountTableRow key={row.rule.id} row={row} {...props} />
        ))}
      </tbody>
    </table>
  );
}
