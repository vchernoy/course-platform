import { MailtoLink } from "@/components/MailtoLink";

/**
 * Shown where a student with a disputed payment would otherwise read "not enrolled" or see "Pay":
 * the household members read it too, so it doesn't say who asked their bank.
 */
export function PausedAccessNote({ contact, className = "" }: { contact: string; className?: string }) {
  return (
    <div className={`rounded-xl border border-zinc-200 bg-white px-5 py-4 text-sm text-zinc-700 shadow-sm ${className}`} data-access-paused>
      <p className="font-medium text-zinc-900">Access to this course is paused</p>
      <p className="mt-1">
        A question about its payment is being settled with the bank, which can take a while. Your progress is kept. If you have a
        question or think this is a mistake, write to{" "}
        <MailtoLink email={contact} className="font-medium text-zinc-900 underline underline-offset-2" />.
      </p>
    </div>
  );
}
