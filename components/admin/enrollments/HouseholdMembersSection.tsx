import { AdminHostedHouseholds, type HostedHouseholdView } from "@/components/admin/AdminHousehold";
import { householdResultText } from "@/lib/admin-messages";
import type { EnrollmentReport } from "@/lib/enrollments-report";
import { RELATION_LABEL, RELATIONS } from "@/lib/household";
import type { HostedHousehold } from "@/lib/household-hosted";
import type { PersonNames } from "@/lib/person-names";

/** How many household members were asked for, approved, declined and are pending, by relation. */
function HouseholdRequestStats({ requests }: { requests: EnrollmentReport["householdRequests"] }) {
  return (
    <table className="mt-3 text-sm" data-household-stats>
      <thead className="text-xs uppercase tracking-wide text-zinc-500">
        <tr>
          {["", "Asked", "Approved", "Declined", "Pending"].map((h) => (
            <th key={h} className="px-3 py-1 text-left font-medium">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {RELATIONS.map((rel) => (
          <tr key={rel}>
            <td className="px-3 py-1 text-zinc-700">{RELATION_LABEL[rel]}</td>
            {(["asked", "approved", "declined", "pending"] as const).map((k) => (
              <td key={k} className="px-3 py-1 text-zinc-900">{requests[rel][k]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function hostedView(h: HostedHousehold): HostedHouseholdView {
  return {
    key: h.key,
    host: h.host,
    hostAccess: h.active ? `has access${h.until ? ` until ${h.until}` : ""}` : "no access now (members have none either)",
    members: h.members.map((m) => ({ email: m.email, relation: m.relation, approvedAt: m.approvedAt })),
  };
}

type Props = {
  offering: string;
  /** How many household members a payment covers. */
  seats: number;
  requests: EnrollmentReport["householdRequests"];
  /** Households of students who didn't pay through the site. */
  hosted: readonly HostedHousehold[];
  names: PersonNames;
  /** `?household=`: the result of a household form. */
  result?: string;
};

/** Household members (#96) of the course: the result of the last form, the numbers, and households without a payment. */
export function HouseholdMembersSection({ offering, seats, requests, hosted, names, result }: Props) {
  const resultText = householdResultText(result);
  return (
    <section className="mt-10" id="household">
      <h2 className="text-lg font-semibold text-zinc-900">Household members</h2>
      {resultText ? <p role="status" className="mt-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{resultText}</p> : null}
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        {seats > 0
          ? `One payment covers ${seats === 1 ? "one household member" : `${seats} household members`} (householdSeats in offering.yaml). Payers ask on the course page; approve or add them under each payment above. Members get the payer's access and lose it with a refund, or while the payment is disputed.`
          : "Household members are off for this offering (householdSeats: 0)."}
      </p>
      <HouseholdRequestStats requests={requests} />
      <AdminHostedHouseholds offering={offering} seats={seats} names={names} households={hosted.map(hostedView)} />
    </section>
  );
}
