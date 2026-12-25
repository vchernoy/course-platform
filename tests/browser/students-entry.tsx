import { createRoot } from "react-dom/client";
import { StudentsTable } from "../../components/admin/StudentsTable";
import type { RosterRow } from "../../lib/roster";

const row = (over: Partial<RosterRow> & Pick<RosterRow, "email">): RosterRow => ({ offering: "spring", via: ["paid"], status: "active", refunds: 0, discounts: [], codes: [], members: [], ...over });
const rows: RosterRow[] = [
  row({ email: "ann@example.com", name: "Ann Lee", paid: { amount: 48000, currency: "usd", times: 1 }, sessions: ["cs_test_ann1"], codes: ["FRIENDS"], members: [{ email: "bob@example.com", relation: "spouse" }], addedAt: "2027-03-01" }),
  row({ email: "bob@example.com", via: ["household"], householdOf: "ann@example.com", relation: "spouse", addedAt: "2027-03-02" }),
  row({ email: "cat@example.com", via: ["manual"], addedBy: "owner@example.com", until: "2027-09-30", addedAt: "2027-03-03" }),
  row({ email: "dan@example.com", via: ["credit"], discounts: ["returning"], addedAt: "2027-03-04" }),
  row({ email: "eve@example.com", status: "refunded", refunds: 1, addedAt: "2027-03-05" }),
  row({ email: "fay@example.com", paid: { amount: 48000, currency: "usd", times: 2 }, addedAt: "2027-03-06" }),
  row({ email: "old@example.com", offering: "fall", via: ["file"], status: "expired", until: "2026-12-31" }),
  row({ email: "ann@example.com", name: "Ann Lee", offering: "past-xl", via: ["xl"], status: "past", paid: { amount: 45000, currency: "usd", times: 2 }, addedAt: "2023-07-07", purchases: [{ product: "Webinar", date: "2023-07-07", amount: 30, currency: "usd" }, { product: "Course, Sep", date: "2024-09-20", amount: 420, currency: "usd" }] }),
  row({ email: "gus@example.com", name: "Gus Old", offering: "past-xl", via: ["xl"], status: "past", paid: { amount: 37000, currency: "usd", times: 1 }, addedAt: "2022-03-23", purchases: [{ product: "Course, Mar", date: "2022-03-23", amount: 370, currency: "usd" }], unsubscribed: true }),
  // Unsubscribed from the old list on the past-XL row only; also had (closed) access to a new course.
  row({ email: "hal@example.com", offering: "past-xl", via: ["xl"], status: "past", unsubscribed: true }),
  row({ email: "hal@example.com", offering: "fall", via: ["manual"], status: "closed" }),
];
// With #actions: rows can be selected and acted on (the actions are stubs, tests/browser/students-action-stubs.ts).
const actions = window.location.hash === "#actions" ? { currentTitle: "Spring class", currency: "usd", writable: true, relations: [{ value: "spouse", label: "Spouse or partner" }], recordIds: { "ann@example.com": "a".repeat(64) } } : undefined;
createRoot(document.querySelector("#root")!).render(
  <StudentsTable rows={rows} current="spring" titles={{ spring: "Spring class", fall: "Fall class", "past-xl": "Past (XL)" }} initialSearch={window.location.search} actions={actions} />
);
