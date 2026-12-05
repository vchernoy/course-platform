import Link from "next/link";
import { isAnyOfferingOwner } from "@/lib/admin-auth";
import { sendTestAlertAction } from "@/lib/alert-actions";
import { alertChannels } from "@/lib/alerts";
import { getCurrentUserEmail } from "@/lib/authz";

const CHANNEL_LABEL = { slack: "Slack", email: "email" } as const;

export default async function AdminHomePage({ searchParams }: { searchParams: Promise<{ alert?: string }> }) {
  const owner = isAnyOfferingOwner(await getCurrentUserEmail());
  const channels = alertChannels();
  const { alert } = await searchParams;
  return (
    <main>
      <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Admin</h1>
      <p className="mt-2 max-w-xl text-sm text-zinc-600">
        Draft editing, preview, and local publish are available for supported offering lessons and site pages.
        Local filesystem publishing (writes under <code className="text-xs">content/</code> from drafts under{" "}
        <code className="text-xs">.data/drafts/</code>) is for development and self-hosted setups only—not typical
        serverless production. Git-backed publishing is planned; see{" "}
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
          {alert ? (
            <p className="mt-2 font-medium text-zinc-900" role="status">
              {alert === "none" ? "Test alert: nothing was delivered." : `Test alert sent by ${alert.split("+").map((c) => CHANNEL_LABEL[c as keyof typeof CHANNEL_LABEL] ?? c).join(" and ")}.`}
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
