import { loadHouseholds } from "@/lib/enrollment-records";
import type { HouseholdMember } from "@/lib/household";
import { loadStudentsForCustomer, studentAccessUntil, studentAllowsOffering, todayUtc } from "@/lib/students";

export type HostedHousehold = { key: string; host: string; active: boolean; until?: string; members: HouseholdMember[] };

/**
 * Households of one offering that aren't tied to a payment (lib/household.ts `host`), with each
 * host's own access now (deployed data), sorted by host. Empty households are left out.
 */
export function hostedHouseholdsOf(customer: string, offering: string, today: string = todayUtc()): HostedHousehold[] {
  const own = loadStudentsForCustomer(customer, { household: false });
  const out: HostedHousehold[] = [];
  for (const h of loadHouseholds(customer).values()) {
    if (!h.host || h.offering !== offering || !h.members.length) continue;
    const active = studentAllowsOffering(own, h.host, offering, today);
    const until = studentAccessUntil(own, h.host, offering) ?? undefined;
    out.push({ key: h.stripeSession, host: h.host, active, ...(until ? { until } : {}), members: h.members });
  }
  return out.sort((a, b) => a.host.localeCompare(b.host));
}
