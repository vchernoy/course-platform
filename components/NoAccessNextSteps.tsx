import Link from "next/link";
import { MailtoLink } from "@/components/MailtoLink";
import { PausedAccessNote } from "@/components/PausedAccessNote";
import type { NoAccessHelp } from "@/lib/no-access-actions";

/**
 * The 403 page's next steps (app/forbidden.tsx): the course's sales page when everyone may open it
 * ("open for enrollment" only when buying is possible now), and who to write to.
 */
export function NoAccessNextSteps({ help }: { help: NoAccessHelp }) {
  const { nextStep, contact } = help;
  if (help.paused) return <PausedAccessNote contact={contact} className="mt-6" />;
  return (
    <>
      {nextStep ? (
        <div className="mt-6 rounded-xl border border-zinc-200 bg-white px-5 py-4 shadow-sm" data-no-access-next-step>
          {nextStep.enrollmentOpen ? (
            <p className="text-sm font-medium text-zinc-900" data-enrollment-open>
              This course is open for enrollment
            </p>
          ) : null}
          <Link
            href={nextStep.href}
            className={`${nextStep.enrollmentOpen ? "mt-3 " : ""}inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800`}
          >
            {nextStep.enrollmentOpen ? "Go to the course page" : "See the course page"}
          </Link>
        </div>
      ) : null}
      <p className="mt-6 text-sm text-zinc-600" data-no-access-contact>
        Still stuck? Write to{" "}
        <MailtoLink email={contact} className="font-medium text-zinc-900 underline underline-offset-2" />{" "}
        and we&apos;ll help you get in.
      </p>
    </>
  );
}
