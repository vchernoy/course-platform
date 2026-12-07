// The Students table's actions (components/admin/StudentActions.tsx) in the browser harness: each
// server action records what the form sent, so a test can check the fields.
type Sent = { action: string; fields: Record<string, string> };
const w = window as unknown as { __sent?: Sent[] };
const record = (action: string) => async (formData: FormData) => {
  const fields: Record<string, string> = {};
  for (const [k, v] of formData) fields[k] = String(v);
  (w.__sent ??= []).push({ action, fields });
};
export const changeAccessAction = record("access");
export const resendWelcomeAction = record("welcome");
export const giveCreditAction = record("credit");
export const createDiscountCodeAction = record("discount");
export const decideHouseholdAction = record("household");
