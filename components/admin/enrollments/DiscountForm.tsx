import { PromoCodeInput } from "@/components/admin/PromoCodeInput";
import { createDiscountCodeAction } from "@/lib/discount-code-actions";

function PromoCodeField() {
  return (
    <div className="grid gap-1">
      <label htmlFor="promo-code" className="text-zinc-700">
        Promo code
      </label>
      <PromoCodeInput id="promo-code" />
      <span className="text-xs text-zinc-500">
        8–64 letters, digits, - or _ (from 4 when only the emails below can use it). A promo code works only when the buyer types it or opens a link with it. Empty: a discount
        without a code, applied by itself to the emails below.
      </span>
    </div>
  );
}

function ValueFields({ currency }: { currency: string }) {
  return (
    <fieldset className="grid gap-1">
      <legend className="text-zinc-700">Discount</legend>
      <span className="flex flex-wrap items-center gap-3">
        <input name="value" inputMode="decimal" required placeholder="15" className="w-24 rounded border border-zinc-300 px-2 py-1" />
        <label className="flex items-center gap-1">
          <input type="radio" name="kind" value="percent" defaultChecked /> % off
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="kind" value="amount" /> {currency.toUpperCase()} off
        </label>
      </span>
    </fieldset>
  );
}

function BuyerFields() {
  return (
    <fieldset className="grid gap-1">
      <legend className="text-zinc-700">Who can use it</legend>
      <label className="flex items-center gap-2">
        <input type="radio" name="who" value="everyone" defaultChecked /> Anyone with the code
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <input type="radio" name="who" value="emails" /> Only these emails:
        <input name="emails" placeholder="pat@mail.net, kim@mail.net" className="min-w-64 flex-1 rounded border border-zinc-300 px-2 py-1" />
      </label>
    </fieldset>
  );
}

function CourseFields() {
  return (
    <fieldset className="grid gap-1">
      <legend className="text-zinc-700">For</legend>
      <label className="flex items-center gap-2">
        <input type="radio" name="for" value="this" defaultChecked /> This course
      </label>
      <label className="flex items-center gap-2">
        <input type="radio" name="for" value="all" /> All courses of this site (also future ones)
      </label>
    </fieldset>
  );
}

function DateFields() {
  return (
    <span className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2">
        From <input name="from" type="date" className="w-40 rounded border border-zinc-300 px-2 py-1" />
      </label>
      <label className="flex items-center gap-2">
        Last day <input name="until" type="date" className="w-40 rounded border border-zinc-300 px-2 py-1" />
      </label>
      <span className="text-xs text-zinc-500">empty: from now, no end</span>
    </span>
  );
}

function UseLimitFields() {
  return (
    <span className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2">
        Uses in total <input name="maxUses" inputMode="numeric" placeholder="no limit" className="w-24 rounded border border-zinc-300 px-2 py-1" />
      </label>
      <label className="flex items-center gap-2">
        Per person <input name="maxUsesPerUser" inputMode="numeric" defaultValue="1" className="w-16 rounded border border-zinc-300 px-2 py-1" />
      </label>
    </span>
  );
}

/** Makes a promo code or a discount that applies by itself (lib/discount-code-actions.ts). */
export function DiscountForm({ offering, currency }: { offering: string; currency: string }) {
  return (
    <form action={createDiscountCodeAction} className="mt-4 grid max-w-xl gap-2 rounded-xl border border-zinc-200 bg-white p-4 text-sm" data-discount-form>
      <input type="hidden" name="offering" value={offering} />
      <p className="font-medium text-zinc-900">New promo code or discount</p>
      <PromoCodeField />
      <ValueFields currency={currency} />
      <BuyerFields />
      <CourseFields />
      <DateFields />
      <UseLimitFields />
      <label className="grid gap-1">
        <span className="text-zinc-700">Name the buyer sees next to the price (optional)</span>
        <input name="label" maxLength={80} placeholder="Winter discount" className="rounded border border-zinc-300 px-2 py-1" />
      </label>
      <button type="submit" className="mt-1 justify-self-start rounded bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-700">
        Save
      </button>
    </form>
  );
}
