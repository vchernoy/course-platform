"use client";

import { useEffect, useMemo, useState } from "react";
import type { RosterRow, RosterStatus, RosterVia } from "@/lib/roster";
import { StudentActions, type StudentActionsProps } from "@/components/admin/StudentActions";
import {
  filterRoster,
  parseRosterFilters,
  rosterCsv,
  rosterFiltersQuery,
  PAST_COURSE,
  SPECIAL,
  SPECIAL_LABEL,
  STATUS_LABEL,
  VIA_LABEL,
  type RosterFilters,
  type Special,
} from "@/lib/roster-filter";

const VIAS: RosterVia[] = ["paid", "credit", "manual", "household", "file", "xl"];
const STATUSES: RosterStatus[] = ["active", "expired", "closed", "refunded", "disputed", "past"];
const STATUS_CLASS: Record<RosterStatus, string> = {
  active: "bg-emerald-50 text-emerald-900 border-emerald-200",
  expired: "bg-zinc-100 text-zinc-700 border-zinc-200",
  closed: "bg-zinc-100 text-zinc-700 border-zinc-300",
  refunded: "bg-amber-50 text-amber-900 border-amber-200",
  disputed: "bg-red-50 text-red-900 border-red-200",
  past: "bg-sky-50 text-sky-900 border-sky-200",
};

function money(minor: number | undefined, currency = "usd"): string {
  if (minor === undefined) return "";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase(), maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

const keyOf = (r: RosterRow) => `${r.offering} ${r.email}`;

function toggle<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-full border px-2.5 py-0.5 text-xs ${on ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50"}`}
    >
      {children}
    </button>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="w-20 shrink-0 text-xs font-medium text-zinc-500">{label}</span>
      {children}
    </div>
  );
}

/**
 * The admin's Students table (#167): every person with a way into the customer's offerings, one row
 * each, filtered in the browser. Filters live in the URL query (lib/roster-filter.ts).
 */
export function StudentsTable({
  rows,
  current,
  titles,
  initialSearch = "",
  actions,
}: {
  rows: RosterRow[];
  current: string;
  titles: Record<string, string>;
  initialSearch?: string;
  /** Without it the table has no selection (e.g. read-only views). */
  actions?: Omit<StudentActionsProps, "selected" | "unsubscribed" | "rowsByEmail" | "current" | "view" | "onClear">;
}) {
  const [f, setF] = useState<RosterFilters>(() => parseRosterFilters(initialSearch, current));
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  // A filter change unticks everyone it hides, so widening the filter again never brings them back ticked.
  const setFilters = (n: RosterFilters) => {
    setF(n);
    const visible = new Set(filterRoster(rows, n).map(keyOf));
    setPicked((p) => new Set([...p].filter((k) => visible.has(k))));
  };
  // Unsubscribed from the old list on any row (e.g. their past-XL row), for the mailing CSV.
  const unsubscribed = useMemo(() => new Set(rows.filter((r) => r.unsubscribed).map((r) => r.email)), [rows]);
  const nameByEmail = useMemo(() => new Map(rows.flatMap((r) => (r.name ? [[r.email, r.name] as const] : []))), [rows]);
  const withName = (email: string) => (nameByEmail.get(email) ? `${nameByEmail.get(email)} · ${email}` : email);
  const rowsByEmail = useMemo(() => {
    const m = new Map<string, RosterRow[]>();
    for (const r of rows) m.set(r.email, [...(m.get(r.email) ?? []), r]);
    return m;
  }, [rows]);
  // Keep the filters in the address (replace, so Back leaves the page).
  useEffect(() => {
    const q = rosterFiltersQuery(f, current);
    if (q !== window.location.search) window.history.replaceState(null, "", `${window.location.pathname}${q}${window.location.hash}`);
  }, [f, current]);

  // Past students only have the status "Past": choosing their course shows it too.
  const withPast = (n: RosterFilters): RosterFilters => {
    const pastChosen = n.course === "all" ? rows.some((r) => r.offering === PAST_COURSE) : n.course.includes(PAST_COURSE);
    return pastChosen && n.status.length && !n.status.includes("past") ? { ...n, status: [...n.status, "past"] } : n;
  };
  const shown = useMemo(() => filterRoster(rows, f), [rows, f]);
  // Nobody shown: people whom only the status chips hide, e.g. someone searched for whose payment is disputed.
  const hiddenByStatus = useMemo(() => (shown.length || !f.status.length ? 0 : new Set(filterRoster(rows, { ...f, status: [] }).map((r) => r.email)).size), [rows, f, shown]);
  const offerings = useMemo(() => [...new Set([current, ...rows.map((r) => r.offering)])], [rows, current]);
  const manyCourses = f.course === "all" || f.course.length > 1;
  // Only rows still shown count as selected (also guards the moment between a filter change and the untick).
  const selected = useMemo(() => shown.filter((r) => picked.has(keyOf(r))), [shown, picked]);
  const allShownPicked = shown.length > 0 && selected.length === shown.length;
  const pick = (r: RosterRow) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(keyOf(r))) n.delete(keyOf(r));
      else n.add(keyOf(r));
      return n;
    });
  const cols = (manyCourses ? 9 : 8) + (actions ? 1 : 0);

  const download = () => {
    const blob = new Blob([rosterCsv(shown)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${current}-students.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div data-students-table>
      <div className="space-y-2 rounded-xl border border-zinc-200 bg-white p-3">
        <Group label="Course">
          <Chip on={f.course === "all"} onClick={() => setFilters(withPast({ ...f, course: f.course === "all" ? [current] : "all" }))}>
            All courses
          </Chip>
          {offerings.map((o) => (
            <Chip
              key={o}
              on={f.course !== "all" && f.course.includes(o)}
              onClick={() => {
                const next = toggle(f.course === "all" ? [] : f.course, o);
                setFilters(withPast({ ...f, course: next.length ? next : [current] }));
              }}
            >
              {titles[o] ?? o}
              {o === current ? " (this)" : ""}
            </Chip>
          ))}
        </Group>
        <Group label="How">
          {VIAS.map((v) => (
            <Chip key={v} on={f.via.includes(v)} onClick={() => setFilters({ ...f, via: toggle(f.via, v) })}>
              {VIA_LABEL[v]}
            </Chip>
          ))}
        </Group>
        <Group label="Status">
          {STATUSES.map((s) => (
            <Chip key={s} on={f.status.includes(s)} onClick={() => setFilters({ ...f, status: toggle(f.status, s) })}>
              {STATUS_LABEL[s]}
            </Chip>
          ))}
        </Group>
        <Group label="Only">
          {SPECIAL.map((s: Special) => (
            <Chip key={s} on={f.has.includes(s)} onClick={() => setFilters({ ...f, has: toggle(f.has, s) })}>
              {SPECIAL_LABEL[s]}
            </Chip>
          ))}
        </Group>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-20 shrink-0 text-xs font-medium text-zinc-500">Search</span>
          <input
            type="search"
            value={f.q}
            onChange={(e) => setFilters({ ...f, q: e.target.value })}
            placeholder="email or name"
            aria-label="Search by email or name"
            className="w-64 rounded border border-zinc-300 px-2 py-1 text-sm"
          />
          <button type="button" onClick={() => setFilters(parseRosterFilters("", current))} className="text-xs text-zinc-600 underline-offset-2 hover:underline">
            Reset
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-zinc-700" data-students-count>
          {shown.length} of {rows.length}
        </p>
        <button type="button" onClick={download} className="rounded border border-zinc-300 bg-white px-3 py-1 text-sm hover:bg-zinc-50">
          Download CSV ({shown.length})
        </button>
      </div>
      {actions && selected.length ? (
        <StudentActions {...actions} selected={selected} unsubscribed={unsubscribed} rowsByEmail={rowsByEmail} current={current} view={rosterFiltersQuery(f, current)} onClear={() => setPicked(new Set())} />
      ) : actions ? (
        <p className="mt-2 text-xs text-zinc-500">Tick people in the table to give access, a household member, a credit or a discount, or to find a payment to refund.</p>
      ) : null}

      <div className="mt-2 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              {actions ? (
                <th className="w-8 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={allShownPicked ? "Unselect all shown" : "Select all shown"}
                    checked={allShownPicked}
                    onChange={() => setPicked(allShownPicked ? new Set() : new Set(shown.map(keyOf)))}
                  />
                </th>
              ) : null}
              <th className="px-3 py-2 font-medium">Student</th>
              {manyCourses ? <th className="px-3 py-2 font-medium">Course</th> : null}
              <th className="px-3 py-2 font-medium">How</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Until</th>
              <th className="px-3 py-2 font-medium">Paid</th>
              <th className="px-3 py-2 font-medium">Discounts</th>
              <th className="px-3 py-2 font-medium">Household</th>
              <th className="px-3 py-2 font-medium">Added</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {shown.map((r) => (
              <tr key={keyOf(r)} className={`align-top ${picked.has(keyOf(r)) ? "bg-sky-50" : ""}`} data-student-row>
                {actions ? (
                  <td className="px-3 py-2">
                    <input type="checkbox" aria-label={`Select ${r.email}`} checked={picked.has(keyOf(r))} onChange={() => pick(r)} />
                  </td>
                ) : null}
                <td className="px-3 py-2">
                  <div className="text-zinc-900">{r.email}</div>
                  {r.name ? <div className="text-xs text-zinc-500">{r.name}</div> : null}
                </td>
                {manyCourses ? <td className="px-3 py-2 text-zinc-700">{titles[r.offering] ?? r.offering}</td> : null}
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    {r.via.map((v) => (
                      <span key={v} className="rounded border border-zinc-200 px-1.5 py-0.5 text-xs text-zinc-700">
                        {VIA_LABEL[v]}
                      </span>
                    ))}
                  </div>
                  {r.addedBy ? <div className="mt-0.5 text-xs text-zinc-500">by {r.addedBy}</div> : null}
                </td>
                <td className="px-3 py-2">
                  <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-zinc-700">{r.until ?? (r.status === "active" ? "no end" : "")}</td>
                <td className="whitespace-nowrap px-3 py-2 text-zinc-700">
                  {r.paid ? money(r.paid.amount, r.paid.currency) : "—"}
                  {r.paid && r.paid.times > 1 && r.offering !== PAST_COURSE ? <div className="text-xs text-amber-700">paid {r.paid.times}×</div> : null}
                  {r.refunds ? <div className="text-xs text-amber-700">{r.refunds} refunded</div> : null}
                  {r.purchases?.length ? (
                    <details className="text-xs text-zinc-600">
                      <summary className="cursor-pointer">{r.purchases.length === 1 ? "1 purchase" : `${r.purchases.length} purchases`}</summary>
                      <ul className="mt-1 space-y-0.5">
                        {r.purchases.map((p, i) => (
                          <li key={i} className="whitespace-normal">
                            {p.date} · {p.product}
                            {p.amount !== undefined ? ` · ${money(Math.round(p.amount * 100), p.currency)}` : ""}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  {r.unsubscribed ? <div className="text-xs text-zinc-500">unsubscribed</div> : null}
                </td>
                <td className="px-3 py-2 text-xs text-zinc-700">{[...r.discounts, ...r.codes.filter((c) => !r.discounts.includes(c))].join(", ")}</td>
                <td className="px-3 py-2 text-xs text-zinc-700">
                  {r.householdOf ? (
                    <div>
                      member of <span className="text-zinc-900">{withName(r.householdOf)}</span>
                      {r.relation ? ` (${r.relation})` : ""}
                    </div>
                  ) : null}
                  {r.members.map((m) => (
                    <div key={m.email}>
                      + {withName(m.email)} ({m.relation})
                    </div>
                  ))}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-xs text-zinc-500">{r.addedAt ?? ""}</td>
              </tr>
            ))}
            {!shown.length ? (
              <tr>
                <td colSpan={cols} className="px-3 py-6 text-center text-sm text-zinc-500">
                  No one matches these filters.
                  {hiddenByStatus ? (
                    <div className="mt-1" data-hidden-by-status>
                      {hiddenByStatus === 1 ? "1 person matches" : `${hiddenByStatus} people match`} with another status.{" "}
                      <button type="button" onClick={() => setFilters({ ...f, status: [] })} className="font-medium text-zinc-900 underline underline-offset-2">
                        Show all statuses
                      </button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
