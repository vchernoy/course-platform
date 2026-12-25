import { firstNameOf } from "@/lib/account-name";
import { kitSubscribe, kitTags } from "@/lib/kit";
import { loadOffering } from "@/lib/offerings";
import { loadWelcomeIntro, sendWelcomeEmail } from "@/lib/welcome-email";

export type CreditWelcomeInput = {
  customer: string;
  email: string;
  /** The name on their account, if any: greets them, as a paid buyer's name does. In Kit it only fills an empty first name. */
  name?: string;
  offering: string;
  /** Last day with access, as written on the credit enrollment. */
  until?: string;
  /** Ticked "email me about future classes". */
  newsOptIn: boolean;
  siteOrigin: string;
};

type Deps = {
  kitSubscribe: typeof kitSubscribe;
  sendWelcomeEmail: typeof sendWelcomeEmail;
  loadOffering: typeof loadOffering;
  loadWelcomeIntro: typeof loadWelcomeIntro;
};

const DEFAULT_DEPS: Deps = { kitSubscribe, sendWelcomeEmail, loadOffering, loadWelcomeIntro };

/**
 * After a free enrollment with a credit: the same welcome email a paid buyer gets (no-op without a
 * Resend key), and the mailing list only if they asked for it. Best effort and independent: the
 * enrollment is already written, so a failure is logged and never undoes it.
 */
export async function welcomeCreditEnrollment(input: CreditWelcomeInput, deps: Deps = DEFAULT_DEPS): Promise<void> {
  const { customer, email, name, offering, until, newsOptIn, siteOrigin } = input;
  const [kit, welcome] = await Promise.allSettled([
    newsOptIn ? deps.kitSubscribe(customer, email, [kitTags.student(offering)], { firstNameIfNone: firstNameOf(name) }) : Promise.resolve("skipped"),
    (async () => {
      const o = deps.loadOffering(offering);
      return deps.sendWelcomeEmail(customer, {
        record: { email, ...(name ? { name } : {}), offering, ...(until ? { until } : {}) },
        offeringTitle: o.title,
        siteOrigin,
        modules: o.modules.filter((m) => !m.draft),
        intro: deps.loadWelcomeIntro(offering),
      });
    })(),
  ]);
  if (kit.status === "rejected") console.error(`[checkout] ${offering}: Kit: ${errorText(kit.reason)}`);
  if (welcome.status === "rejected") console.error(`[checkout] ${offering}: welcome email not sent: ${errorText(welcome.reason)}`);
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
