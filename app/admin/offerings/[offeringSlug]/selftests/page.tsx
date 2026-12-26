import { logErrorText } from "@/lib/log-error";
import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import type { PluggableList } from "unified";
import { lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { selfTestsInSource } from "@/lib/mdx-self-test-blocks";
import { loadLessonSource, loadOffering } from "@/lib/offerings";
import { selfTestReport } from "@/lib/self-test-results";
import { allSelfTestResults } from "@/lib/self-test-store";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ offeringSlug: string }> };

export const metadata: Metadata = { title: "Self-tests · Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** Owners and editors: how students did on each self-test (#18). Aggregates only, no names. */
export default async function AdminSelfTestsPage({ params }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  if (!canAdminMutateOffering(await getCurrentUserEmail(), offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const tests = offering.modules.flatMap((m) =>
    m.lessons.flatMap((l) => {
      try {
        return selfTestsInSource(prepareLessonMdxSource(loadLessonSource(offeringSlug, m.slug, l.slug), offeringSlug), [...lessonRemarkPlugins()] as PluggableList).map((t) => ({ ...t, page: l.slug, pageTitle: l.title }));
      } catch {
        return [];
      }
    })
  );
  let report = new Map<string, ReturnType<typeof selfTestReport> extends Map<string, infer R> ? R : never>();
  let failed = false;
  if (tests.length) {
    try {
      report = selfTestReport(await allSelfTestResults(), offeringSlug);
    } catch (e) {
      console.error(`[selftest] report for ${offeringSlug}: ${logErrorText(e)}`);
      failed = true;
    }
  }

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Self-tests
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Self-tests</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Each student&apos;s last score is saved when they press Check answers. Editing a self-test&apos;s questions starts it afresh.
      </p>
      {failed ? <p className="mt-4 text-sm text-red-700">Couldn&apos;t load results just now. Please reload in a minute.</p> : null}
      {tests.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">No self-tests in this offering yet.</p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="min-w-full text-left text-sm" data-selftest-report>
            <thead className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="py-2 pr-4 font-medium">Page</th>
                <th className="py-2 pr-4 font-medium">Self-test</th>
                <th className="py-2 pr-4 font-medium">Questions</th>
                <th className="py-2 pr-4 font-medium">Students</th>
                <th className="py-2 pr-4 font-medium">Average</th>
                <th className="py-2 pr-4 font-medium">All right</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {tests.map((t) => {
                const r = report.get(t.id);
                return (
                  <tr key={`${t.page}-${t.id}`}>
                    <td className="py-2 pr-4">
                      <Link href={`/offerings/${offeringSlug}/${t.page}`} className="underline-offset-2 hover:underline">
                        {t.pageTitle}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">{t.title}</td>
                    <td className="py-2 pr-4">{t.questions}</td>
                    <td className="py-2 pr-4">{r?.students ?? 0}</td>
                    <td className="py-2 pr-4">{r ? `${r.averagePercent}%` : "—"}</td>
                    <td className="py-2 pr-4">{r ? r.perfect : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
