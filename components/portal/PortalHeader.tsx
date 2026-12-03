import Link from "next/link";
import { PLATFORM_NAME } from "@/lib/brand";
import { DashboardSignOutButton } from "@/components/dashboard/DashboardSignOutButton";
import { StylePicker } from "@/components/theme/StylePicker";

type Props = {
  email: string | null | undefined;
  activeNav: "dashboard" | "offering";
};

export function PortalHeader({ email, activeNav }: Props) {
  return (
    <header className="border-b border-zinc-200 bg-white shadow-sm">
      {/* One row on phones: the email and the Style label are hidden there (the email is in the course
          sidebar menu). If it still does not fit, the nav wraps to a second row instead of overflowing. */}
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:px-6 sm:py-4">
        <div className="flex min-w-0 items-baseline gap-3">
          <Link
            href="/"
            className="whitespace-nowrap text-base font-semibold sm:text-lg tracking-tight text-zinc-900 hover:text-zinc-700"
          >
            {PLATFORM_NAME}
          </Link>
          <span className="hidden truncate text-sm text-zinc-600 sm:inline" title={email ?? undefined}>
            {email ?? "—"}
          </span>
        </div>
        <nav className="ml-auto flex flex-wrap items-center justify-end gap-2 sm:gap-3">
          {activeNav === "offering" ? (
            <Link
              href="/dashboard"
              className="text-sm font-medium text-zinc-700 underline-offset-4 hover:text-zinc-900 hover:underline"
            >
              Dashboard
            </Link>
          ) : (
            <span className="hidden text-sm font-medium text-zinc-500 sm:inline">Dashboard</span>
          )}
          <StylePicker />
          <DashboardSignOutButton />
        </nav>
      </div>
    </header>
  );
}
