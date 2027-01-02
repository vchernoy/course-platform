import { logErrorText } from "@/lib/log-error";
import { loadOffering } from "@/lib/offerings";
import { loadWelcomeIntro, sendWelcomeEmail } from "@/lib/welcome-email";

export type AccessWelcomeInput = {
  customer: string;
  /** Who now has access: the email given access, or the new email of a move. */
  email: string;
  offering: string;
  /** Last day with access, if the change sets one. */
  until?: string;
  siteOrigin: string;
  /** Say access opens within about 15 minutes (a change waiting for the deploy). Default true. */
  opensSoon?: boolean;
};

type Deps = {
  sendWelcomeEmail: typeof sendWelcomeEmail;
  loadOffering: typeof loadOffering;
  loadWelcomeIntro: typeof loadWelcomeIntro;
};

const DEFAULT_DEPS: Deps = { sendWelcomeEmail, loadOffering, loadWelcomeIntro };

/**
 * After an owner gives access by hand (Student access, "Send the welcome email" ticked): the same
 * welcome email a buyer gets, saying access opens within about 15 minutes (the next deploy). Not added
 * to Kit: the person never agreed to the mailing list. Best effort: the access change is already
 * saved, so a failure only comes back as "failed" for the admin to see.
 */
export async function welcomeAccessGrant(input: AccessWelcomeInput, deps: Deps = DEFAULT_DEPS): Promise<"sent" | "disabled" | "failed"> {
  const { customer, email, offering, until, siteOrigin, opensSoon = true } = input;
  try {
    const o = deps.loadOffering(offering);
    const sent = await deps.sendWelcomeEmail(customer, {
      record: { email, offering, ...(until ? { until } : {}) },
      offeringTitle: o.title,
      siteOrigin,
      modules: o.modules.filter((m) => !m.draft),
      intro: deps.loadWelcomeIntro(offering),
      ...(opensSoon ? { opensSoon: true } : {}),
    });
    // Over the day's Resend budget (lib/email-budget.ts): shown to the admin as not sent.
    return sent === "skipped-budget" ? "failed" : sent;
  } catch (e) {
    console.error(`[access] ${offering}: welcome email not sent: ${logErrorText(e)}`);
    return "failed";
  }
}
