import { liveUses } from "@/lib/discount-live-uses";
import { discountRows, type DiscountRow } from "@/lib/discount-rows";
import { discountUses, loadDiscountsForCustomer } from "@/lib/discounts-load";
import { logErrorText } from "@/lib/log-error";

/**
 * Every discount that can apply to this course (discounts.yaml rules and those made in the admin),
 * with uses and status now. `error`: they can't be read (it is logged), so there are no rows.
 */
export async function loadDiscountRows(customer: string, offeringSlug: string): Promise<{ rows: DiscountRow[]; error: boolean }> {
  try {
    const loaded = loadDiscountsForCustomer(customer);
    const { usesById } = discountUses(customer, await liveUses(customer, offeringSlug));
    return { rows: discountRows(loaded.config.discounts, loaded.adminCodes, usesById, offeringSlug, Date.now()), error: false };
  } catch (e) {
    console.error(`[discounts] ${offeringSlug}: ${logErrorText(e)}`);
    return { rows: [], error: true };
  }
}
