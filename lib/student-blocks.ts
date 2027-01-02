import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { householdSeats, type Household } from "@/lib/household";
import { payerRecord } from "@/lib/household-payer";
import { logErrorText } from "@/lib/log-error";
import { loadOffering } from "@/lib/offerings";
import { telegramConfig } from "@/lib/telegram";

/**
 * What the course overview and the Help page (#98) both offer a student, decided in one place so
 * the two pages can't differ. Callers have checked access to the offering (requireOfferingAccess);
 * the form's action and the Telegram route check again on their own.
 */

/** Household members (#96): only the payer of this offering gets the section; null for others. */
export async function payerHousehold(offeringSlug: string): Promise<{ seats: number; household: Household | undefined } | null> {
  try {
    const seats = householdSeats(loadOffering(offeringSlug));
    const customer = customerOfOffering(offeringSlug);
    const me = await getCurrentUserEmail();
    const paid = seats > 0 && customer && me ? payerRecord(loadEnrollmentRecords(customer), offeringSlug, me) : null;
    if (paid && customer) return { seats, household: loadHouseholds(customer).get(paid.stripeSession) };
  } catch (e) {
    console.error(`[household] ${offeringSlug}: ${logErrorText(e)}`);
  }
  return null;
}

/** Telegram group (#97): offered when the offering has one and the bot is configured. */
export function hasTelegramGroup(offeringSlug: string): boolean {
  return Boolean(loadOffering(offeringSlug).telegram && telegramConfig());
}
