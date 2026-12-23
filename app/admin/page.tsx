import Link from "next/link";
import { isAnyOfferingOwner } from "@/lib/admin-auth";
import { sendTestAlertAction } from "@/lib/alert-actions";
import { alertChannels } from "@/lib/alerts";
import { CHANNEL_LABEL, alertChannelLabels } from "@/lib/alert-labels";
import { getCurrentUserEmail } from "@/lib/authz";
import { emailBudgetStatus } from "@/lib/email-budget";

export default async function AdminHomePage({ searchParams }: { searchParams: Promise<{ alert?: string }> }) {
  const owner = isAnyOfferingOwner(await getCurrentUserEmail());
  const channels = alertChannels();
  const { alert } = await searchParams;
  const mail = owner ? await emailBudgetStatus() : null;
  const mailWarn = mail !== null && mail.limit !== null && (mail.exhausted || mail.count + mail.received >= mail.warnAt);
  return (
    <main>
      <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Admin</h1>
      <p className="mt-2 max-w-xl text-sm text-zinc-600">
        Edit a course lesson or a site page as a draft, preview it, then publish. Publishing commits the page to
        the course repository, and it goes live with the next deploy (about 15 minutes). See{" "}
        <span className="font-medium text-zinc-800">docs/admin-authoring.md</span>.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link
          href="/admin/offerings"
          className="inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800"
        >
          View offerings
        </Link>
        <Link
          href="/admin/sites"
          className="inline-flex rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
        >
          View sites
        </Link>
        <Link
          href="/admin/guide"
          className="inline-flex rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
        >
          Team guide: status and how to test
        </Link>
      </div>

      {owner ? (
        <section aria-labelledby="alerts" className="mt-10 max-w-xl rounded-xl border border-zinc-200 bg-white p-5 text-sm text-zinc-700" data-alerts>
          <h2 id="alerts" className="text-base font-semibold text-zinc-900">
            Alerts
          </h2>
          <p className="mt-1">
            {channels.length
              ? `If a payment can't be recorded you get an alert by ${channels.map((c) => CHANNEL_LABEL[c]).join(" and ")}.`
              : "No alert channel is set up: a payment that can't be recorded only shows in the logs. See docs/alerts.md (Slack or email)."}
          </p>
          {mail ? (
            <p className={`mt-2 ${mailWarn ? "font-medium text-amber-700" : "text-zinc-600"}`} data-email-budget>
              {`Emails today (UTC): ${mail.count} sent${mail.received ? ` and ${mail.received} received` : ""}${mail.limit !== null ? `, of ${mail.limit} in total` : ""}`}
              {mail.exhausted ? " · Resend's daily quota is used up; emails are skipped until 00:00 UTC" : mailWarn ? " · team notifications are being skipped" : ""}
              {mail.shared ? "" : " (this server only: no Redis)"}. See docs/student-emails.md.
            </p>
          ) : null}
          {alert ? (
            <p className="mt-2 font-medium text-zinc-900" role="status">
              {alertChannelLabels(alert).length ? `Test alert sent by ${alertChannelLabels(alert).join(" and ")}.` : "Test alert: nothing was delivered."}
            </p>
          ) : null}
          {channels.length ? (
            <form action={sendTestAlertAction} className="mt-3">
              <button type="submit" className="rounded-lg border border-zinc-300 px-3 py-1.5 font-medium text-zinc-800 hover:bg-zinc-50">
                Send a test alert
              </button>
            </form>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
