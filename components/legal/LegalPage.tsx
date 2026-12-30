import { StylePicker } from "@/components/theme/StylePicker";
import Link from "next/link";
import type { ReactNode } from "react";
import { PLATFORM_NAME } from "@/lib/brand";

/** Shared shell for the platform's legal pages (privacy, terms). */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/" className="text-sm font-semibold text-zinc-900 hover:text-zinc-700">
          {PLATFORM_NAME}
        </Link>
        <StylePicker />
      </header>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight text-zinc-900">{title}</h1>
      <p className="mt-2 text-sm text-zinc-500">Last updated {updated}</p>
      <div className="lesson-mdx mt-8">{children}</div>
      <footer className="mt-12 flex gap-4 text-sm text-zinc-500">
        <Link href="/privacy" className="hover:text-zinc-800">Privacy</Link>
        <Link href="/terms" className="hover:text-zinc-800">Terms</Link>
      </footer>
    </main>
  );
}
