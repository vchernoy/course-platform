/**
 * The status filter of the admin inboxes (Help questions, contact messages): `?show=` is one of the
 * statuses or `all`; anything else (or nothing) is `new`. The item just answered or marked (`to`)
 * stays in view whatever the filter.
 */
import { QUESTION_STATUSES, type QuestionStatus } from "@/lib/questions";

export type StatusShow = QuestionStatus | "all";

export function parseShow(v: unknown): StatusShow {
  return v === "all" || (typeof v === "string" && (QUESTION_STATUSES as readonly string[]).includes(v)) ? (v as StatusShow) : "new";
}

export function filterByShow<T extends { id: string; status: QuestionStatus }>(items: readonly T[], show: StatusShow, keep?: string): T[] {
  return show === "all" ? [...items] : items.filter((x) => x.status === show || x.id === keep);
}

export function countByStatus(items: readonly { status: QuestionStatus }[]): Record<QuestionStatus, number> {
  return Object.fromEntries(QUESTION_STATUSES.map((s) => [s, items.filter((x) => x.status === s).length])) as Record<QuestionStatus, number>;
}
