import type { Metadata } from "next";
import { getCurrentUserEmail } from "@/lib/authz";
import { adminGuidesFor } from "@/lib/admin-guide";
import { compileAdminGuideMarkdown } from "@/lib/mdx-lesson-compile";
import { hasRuNotes } from "@/lib/ru-notes";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";

export const metadata: Metadata = { title: "Team guide · Admin", robots: { index: false, follow: false } };

/** What works, what's coming and how to test, for the team (any admin role); see lib/admin-guide.ts. */
export default async function AdminGuidePage() {
  // The admin layout already requires a signed-in admin.
  const guides = adminGuidesFor(await getCurrentUserEmail());
  const rendered = await Promise.all(
    guides.map(async (g) => {
      try {
        return { customer: g.customer, ru: hasRuNotes(g.source), content: await compileAdminGuideMarkdown(g.source) };
      } catch (e) {
        console.error(`[admin-guide] ${g.customer}: ${e instanceof Error ? e.message : String(e)}`);
        return { customer: g.customer, ru: false, content: <p>This guide has a Markdown error; see the server log.</p> };
      }
    })
  );
  return (
    <main>
      {rendered.length === 0 ? (
        <>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Team guide</h1>
          <p className="mt-2 max-w-xl text-sm text-zinc-600">
            No guide yet. Add <code className="text-xs">content/admin-guide.md</code> to one of your private sources.
          </p>
        </>
      ) : (
        rendered.map((g) => (
          <section key={g.customer} data-admin-guide={g.customer}>
            {rendered.length > 1 ? <p className="text-xs uppercase tracking-wide text-zinc-500">{g.customer}</p> : null}
            {g.ru ? <RuNotesToggle /> : null}
            <article className="lesson-mdx">{g.content}</article>
          </section>
        ))
      )}
    </main>
  );
}
