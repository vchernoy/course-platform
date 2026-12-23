/**
 * Result messages of the admin's access, household, credit and discount forms, shown on the
 * Enrollments page and in the Students table (lib/admin-return.ts sends the result back).
 */
import { householdProblemText } from "@/lib/household";

export const CREDIT_MESSAGES: Record<string, string> = {
  given: "Credit given. It shows here, and comes off the student's price, after the next deploy (about 15 minutes).",
  email: "That isn't an email address.",
  amount: "Enter an amount, e.g. 400 or 199.99.",
  until: "The last day must be a date like 2027-12-31.",
  courses: "List course slugs of this site, or choose any course.",
  scope: "You can give credits only for courses you own.",
  "scope-all": "Only owners of every course can give a credit for any course; list the courses instead.",
  unavailable: "Credits can't be recorded right now (no writable enrollments source).",
  error: "Something went wrong; nothing was recorded.",
};

export const WELCOME_MESSAGES: Record<string, string> = {
  sent: "Welcome email sent.",
  failed: "The welcome email could not be sent (the access change is saved). Write to them yourself.",
  disabled: "No welcome email: sending isn't set up (RESEND_API_KEY).",
};

export const DISCOUNT_MESSAGES: Record<string, string> = {
  created: "Saved. It works, and shows in this list, after the next deploy (about 15 minutes).",
  stopped: "Discount stopped. It stops working with the next deploy (about 15 minutes); purchases already made keep it.",
  code: "A code is 4 to 64 letters, digits, - or _ (e.g. WINTER10).",
  "code-short": "A new code that anyone can use needs at least 8 letters, digits, - or _. Press Generate for one that is hard to guess, or limit a shorter one to some emails.",
  taken: "That code is already used by another discount. Choose another one.",
  percent: "Enter a percent between 0 and 100, e.g. 15.",
  amount: "Enter an amount, e.g. 30 or 19.99.",
  emails: "Enter one or more email addresses (at most 50), separated by commas.",
  "needs-code": "A discount without a code applies by itself, so it needs a list of emails. For everyone, give it a code.",
  "scope-all": "Only owners of every course can make a discount for all courses; make it for this course instead.",
  dates: "Dates must look like 2027-12-31, and the last day can't be before the first one.",
  uses: "Limits must be whole numbers, 1 or more (or empty for no limit).",
  unavailable: "Discounts can't be recorded right now (no writable enrollments source).",
  error: "Something went wrong; nothing was recorded.",
};

export const ACCESS_MESSAGES: Record<string, string> = {
  "done-grant": "Access given. It takes effect with the next deploy (about 15 minutes).",
  "done-end": "Access closed. It takes effect with the next deploy (about 15 minutes). Refund the payment in Stripe separately if needed.",
  "welcome-sent": "Welcome email sent again.",
  "welcome-failed": "The welcome email could not be sent. Write to them yourself.",
  "welcome-disabled": "No welcome email: sending isn't set up (RESEND_API_KEY).",
  "done-move": "Access moved to the new email. It takes effect with the next deploy (about 15 minutes); they sign in with the new email.",
  email: "That isn't an email address.",
  to: "The new email isn't an email address.",
  same: "The new email is the same as the old one.",
  "to-has-access": "The new email already has access to this course, so nothing was moved (a move would replace that access). Give the new email the access you want with \u201cGive access\u201d, then close the old one.",
  until: "The last day must be a date like 2027-12-31.",
  "no-access": "This email has no access to this course (yet), so there is nothing to close or move. Changes from the last 15 minutes may not show yet.",
  unavailable: "Access changes can't be recorded right now (no writable enrollments source).",
  error: "Something went wrong; nothing was recorded.",
};

export function householdResultText(result: string | undefined): string | null {
  return result === "approve" ? "Approved. They get access with the next deploy (about 15 minutes) and a welcome email."
    : result === "decline" ? "Declined."
    : result === "remove" ? "Removed. Their access ends with the next deploy."
    : result?.startsWith("problem:") ? householdProblemText(result) ?? "Something went wrong; nothing was changed."
    : result ? "Something went wrong; nothing was changed." : null;
}

/** The result of a form sent from the Students table (its query keys), or null. */
export function studentsResultText(q: { access?: string; welcome?: string; household?: string; credit?: string; discount?: string }): string | null {
  if (q.access && ACCESS_MESSAGES[q.access]) return `${ACCESS_MESSAGES[q.access]}${q.welcome && WELCOME_MESSAGES[q.welcome] ? ` ${WELCOME_MESSAGES[q.welcome]}` : ""}`;
  if (q.household) return householdResultText(q.household);
  if (q.credit && CREDIT_MESSAGES[q.credit]) return CREDIT_MESSAGES[q.credit];
  if (q.discount && DISCOUNT_MESSAGES[q.discount]) return DISCOUNT_MESSAGES[q.discount];
  return null;
}
