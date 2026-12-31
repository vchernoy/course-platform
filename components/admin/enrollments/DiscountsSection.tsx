import { DiscountForm } from "@/components/admin/enrollments/DiscountForm";
import { DiscountTable } from "@/components/admin/enrollments/DiscountTable";
import { DISCOUNT_MESSAGES } from "@/lib/admin-messages";
import type { DiscountRow } from "@/lib/discount-rows";
import type { PersonNames } from "@/lib/person-names";

type Props = {
  offering: string;
  currency: string;
  rows: readonly DiscountRow[];
  /** The discounts can't be read. */
  error: boolean;
  names: PersonNames;
  /** Discounts can be made and stopped here (there is somewhere to record them). */
  writable: boolean;
  /** `?discount=`: the result of a discount form. */
  result?: string;
};

/** Promo codes and discounts of the course: the result of the last form, the list, and the form for a new one. */
export function DiscountsSection({ offering, currency, rows, error, names, writable, result }: Props) {
  return (
    <section id="discounts" className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">Promo codes and discounts ({rows.length})</h2>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        Every discount that can apply to this course: from <code>config/discounts.yaml</code> and those made here. A promo code is
        typed at checkout or comes in a link like <code className="text-xs">/p/{offering}?code=WINTER10</code>; a discount
        without a code applies by itself to the listed emails. Unlike a credit, a discount can be used again (up to its limits),
        and the price never goes below $1. Uses count paid purchases (not refunded ones).
      </p>
      {result && DISCOUNT_MESSAGES[result] ? (
        <p className="mt-2 rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{DISCOUNT_MESSAGES[result]}</p>
      ) : null}
      {error ? (
        <p className="mt-2 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900">config/discounts.yaml has an error, so discounts can&apos;t be shown (see the logs).</p>
      ) : null}
      {rows.length ? <DiscountTable offering={offering} currency={currency} names={names} writable={writable} rows={rows} /> : null}
      {writable ? <DiscountForm offering={offering} currency={currency} /> : null}
    </section>
  );
}
