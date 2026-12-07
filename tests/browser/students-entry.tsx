import { createRoot } from "react-dom/client";
import { StudentsTable } from "../../components/admin/StudentsTable";
import type { RosterRow } from "../../lib/roster";

const row = (over: Partial<RosterRow> & Pick<RosterRow, "email">): RosterRow => ({ offering: "spring", via: ["paid"], status: "active", refunds: 0, discounts: [], codes: [], members: [], ...over });
const rows: RosterRow[] = [
  row({ email: "ann@example.com", name: "Ann Lee", paid: { amount: 48000, currency: "usd", times: 1 }, codes: ["FRIENDS"], members: [{ email: "bob@example.com", relation: "spouse" }], addedAt: "2027-03-01" }),
  row({ email: "bob@example.com", via: ["household"], householdOf: "ann@example.com", relation: "spouse", addedAt: "2027-03-02" }),
  row({ email: "cat@example.com", via: ["manual"], addedBy: "owner@example.com", until: "2027-09-30", addedAt: "2027-03-03" }),
  row({ email: "dan@example.com", via: ["credit"], discounts: ["returning"], addedAt: "2027-03-04" }),
  row({ email: "eve@example.com", status: "refunded", refunds: 1, addedAt: "2027-03-05" }),
  row({ email: "fay@example.com", paid: { amount: 48000, currency: "usd", times: 2 }, addedAt: "2027-03-06" }),
  row({ email: "old@example.com", offering: "fall", via: ["file"], status: "expired", until: "2026-12-31" }),
];
createRoot(document.querySelector("#root")!).render(<StudentsTable rows={rows} current="spring" titles={{ spring: "Spring class", fall: "Fall class" }} initialSearch={window.location.search} />);
