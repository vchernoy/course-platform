import Link from "next/link";
import type { Metadata } from "next";
import { AccessDeniedSignOut } from "@/components/AccessDeniedSignOut";
import { DifferentEmailHint } from "@/components/DifferentEmailHint";
import { NoAccessNextStepsLoader } from "@/components/NoAccessNextStepsLoader";
import { getCurrentUserEmail } from "@/lib/authz";

export const metadata: Metadata = {
  title: "Access denied",
};

export default async function Forbidden() {
  const showDevHint = process.env.NODE_ENV === "development";
  // The viewer's own address only (the one access is checked against); never anyone else's.
  const email = await getCurrentUserEmail().catch(() => undefined);

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50">
      <main className="mx-auto max-w-lg px-6 py-16">
        <h1 className="text-2xl font-semibold text-zinc-900">
          You don&apos;t have access to this page.
        </h1>
        <DifferentEmailHint email={email} className="mt-3" />
        <AccessDeniedSignOut />
        <NoAccessNextStepsLoader />
        {showDevHint ? (
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            Development only: enrollment is controlled by the local allowlist file under{" "}
            <code className="font-mono">config/</code>.
          </p>
        ) : null}
        <Link
          href="/"
          className="mt-6 inline-block text-sm font-medium text-zinc-700 underline hover:text-zinc-900"
        >
          Back to home
        </Link>
      </main>
    </div>
  );
}
