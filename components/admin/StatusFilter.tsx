import Link from "next/link";
import { QUESTION_STATUSES, type QuestionStatus } from "@/lib/questions";
import type { StatusShow } from "@/lib/status-filter";

/**
 * "2 new · 3 answered · 0 closed · 5 all": each count is a link that shows those items (`?show=`),
 * the current one marked. `label` names what is counted, for a page with two lists.
 */
export function StatusFilter({ counts, show, href, label }: { counts: Record<QuestionStatus, number>; show: StatusShow; href: (show: StatusShow) => string; label?: string }) {
  const total = QUESTION_STATUSES.reduce((n, s) => n + counts[s], 0);
  const items: { key: StatusShow; text: string }[] = [...QUESTION_STATUSES.map((s) => ({ key: s as StatusShow, text: `${counts[s]} ${s}` })), { key: "all", text: `${total} all` }];
  return (
    <nav aria-label={label ? `${label}: filter by status` : "Filter by status"} className="mt-4 text-sm text-zinc-700" data-status-filter>
      {label ? <span className="mr-2 font-medium text-zinc-900">{label}:</span> : null}
      {items.map((it, i) => (
        <span key={it.key}>
          {i ? " · " : ""}
          {it.key === show ? (
            <span aria-current="page" className="rounded bg-zinc-900 px-1.5 py-0.5 font-medium text-white" data-show={it.key}>
              {it.text}
            </span>
          ) : (
            <Link href={href(it.key)} className="underline underline-offset-2" data-show={it.key}>
              {it.text}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}
