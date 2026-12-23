import Link from "next/link";
import type { UnfinishedSelfTest } from "@/lib/offering-self-tests";

/** Shown at once; the rest open on a tap, so a new student's long list doesn't push the lessons away. */
const SHOWN = 5;

function Items({ offeringSlug, tests }: { offeringSlug: string; tests: readonly UnfinishedSelfTest[] }) {
  return (
    <ul className="mt-2">
      {tests.map((t) => (
        <li key={t.id}>
          <Link href={`/offerings/${offeringSlug}/${t.page}`} className="block py-2 text-sm text-zinc-700 underline-offset-2 hover:text-zinc-900 hover:underline">
            {t.title === t.pageTitle ? t.title : `${t.title}: ${t.pageTitle}`}{" "}
            <span className="text-zinc-500">
              ({t.questions} {t.questions === 1 ? "question" : "questions"})
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Self-tests with no saved score yet, on the course page (#294); nothing when there are none. */
export function UnfinishedSelfTests({ offeringSlug, tests }: { offeringSlug: string; tests: readonly UnfinishedSelfTest[] }) {
  if (!tests.length) return null;
  const rest = tests.slice(SHOWN);
  return (
    <section className="mt-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" aria-labelledby="selftests-title" data-unfinished-selftests={tests.length}>
      <h2 id="selftests-title" className="text-lg font-semibold text-zinc-900">
        Self-tests you haven&apos;t taken yet
      </h2>
      <Items offeringSlug={offeringSlug} tests={tests.slice(0, SHOWN)} />
      {rest.length ? (
        <details>
          <summary className="cursor-pointer py-2 text-sm font-medium text-zinc-900">Show {rest.length} more</summary>
          <Items offeringSlug={offeringSlug} tests={rest} />
        </details>
      ) : null}
    </section>
  );
}
