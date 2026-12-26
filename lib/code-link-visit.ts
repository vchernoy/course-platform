/**
 * Discount-code link visits, called from the course landing page: counts `/p/<course>?code=…`
 * opens (lib/code-link-stats.ts). Server-only; the counting runs after the response, and nothing
 * here can break the page.
 */
import { after } from "next/server";
import { headers } from "next/headers";
import { auth } from "@clerk/nextjs/server";
import { configuredCodes, countableCodes, recordCodeVisit } from "@/lib/code-link-stats";
import { customerOfOffering } from "@/lib/content-roots";
import { parseCodesInput } from "@/lib/discounts";
import { loadDiscountsForCustomer } from "@/lib/discounts-load";
import { logErrorText } from "@/lib/log-error";
import { isBot, sourceHost } from "@/lib/referral-attribution";
import { statsStore } from "@/lib/referral-stats";
import { CODE_VIA_APPLY, isCodeLinkOpen } from "@/lib/code-link-via";


export async function trackCodeLinkVisit(offering: string, codeParam: unknown, viaParam: unknown): Promise<void> {
  try {
    const via = typeof viaParam === "string" ? viaParam : null;
    if (via === CODE_VIA_APPLY) return; // typed into the field, not a link
    const raw = parseCodesInput(codeParam);
    const store = statsStore();
    const customer = customerOfOffering(offering);
    if (!raw.length || !store || !customer) return;
    const codes = countableCodes(raw, configuredCodes(loadDiscountsForCustomer(customer).config.discounts, offering));
    if (!codes.length) return;
    const h = await headers();
    if (isBot(h.get("user-agent"))) return;
    const { userId } = await auth();
    const visit = {
      open: isCodeLinkOpen(via),
      visitorId: h.get("x-cp-visitor"),
      source: sourceHost(h.get("referer"), h.get("host") ?? ""),
      userId: userId ?? null,
    };
    after(async () => {
      try {
        for (const code of codes) await recordCodeVisit(store, offering, code, visit);
      } catch (e) {
        console.error(`[code-links] ${offering}: ${logErrorText(e)}`);
      }
    });
  } catch {
    // Outside a request (tests, static render) or no config: nothing to count.
  }
}
