import type { CodeLinkRow } from "@/lib/code-link-stats";
import { topSources } from "@/lib/referral-stats";

/** What links with a promo code did; nothing when no code was opened or paid with. `counted`: opens are counted. */
export function CodeLinksSection({ offering, rows, counted }: { offering: string; rows: readonly CodeLinkRow[]; counted: boolean }) {
  if (!rows.length) return null;
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">Promo code links</h2>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600">
        Links like <code className="text-xs">/p/{offering}?code=WINTER10</code>: how often they were opened, by how many browsers,
        how many people saw the code while signed in, and paid purchases with the code (typed or from a link, not refunded).
        {counted ? null : " Opens aren't counted: Upstash Redis isn't set up."}
      </p>
      <table className="mt-3 text-sm" data-code-links>
        <thead className="text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            {["Code", "Link opens", "People", "Signed in", "Paid", "Top sources"].map((h) => (
              <th key={h} className="px-3 py-1 text-left font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code}>
              <td className="px-3 py-1 font-mono text-zinc-900">{r.code}</td>
              <td className="px-3 py-1">{r.opens}</td>
              <td className="px-3 py-1">{r.people}</td>
              <td className="px-3 py-1">{r.signedIn}</td>
              <td className="px-3 py-1">{r.paid}</td>
              <td className="px-3 py-1 text-zinc-600">{topSources(r.sources).map(([h, n]) => `${h} (${n})`).join(", ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
