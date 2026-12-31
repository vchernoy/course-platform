import { codeLinkRows, readCodeStats, type CodeLinkRow } from "@/lib/code-link-stats";
import { logErrorText } from "@/lib/log-error";
import { statsStore } from "@/lib/referral-stats";

/**
 * The promo code links of one course (lib/code-link-stats.ts): opens need Redis, paid uses come from
 * the payment records. `counted`: Redis is set up, so opens are counted. When it can't be read, that is
 * logged and only the paid uses are there.
 */
export async function loadCodeLinkRows(offeringSlug: string, records: Parameters<typeof codeLinkRows>[1]): Promise<{ rows: CodeLinkRow[]; counted: boolean }> {
  const store = statsStore();
  let rows: CodeLinkRow[];
  try {
    rows = codeLinkRows(store ? await readCodeStats(store, offeringSlug) : [], records, offeringSlug);
  } catch (e) {
    console.error(`[code-links] ${offeringSlug}: ${logErrorText(e)}`);
    rows = codeLinkRows([], records, offeringSlug);
  }
  return { rows, counted: Boolean(store) };
}
