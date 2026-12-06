import { Children, isValidElement, type ReactNode } from "react";
import { findTerm, glossarySections, type Glossary, type GlossaryTerm } from "@/lib/glossary";
import { resolveLessonMdxHref } from "@/lib/mdx-internal-links";

/** The plain text of MDX children (`<Term>**ETF**</Term>` → "ETF"). */
function plainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plainText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return plainText(node.props.children);
  return Children.toArray(node).map(plainText).join("");
}

function names(t: GlossaryTerm): string {
  return [t.en, ...t.also].join(", ");
}

/**
 * Lesson components for the course glossary (lib/glossary.ts). No client JavaScript: the card is a
 * native popover (tap or click the term; Esc, a tap outside or × closes it), so it also works in
 * the admin's HTML preview. Browsers without popovers still show the Russian in the tooltip.
 */
export function createGlossaryComponents(offeringSlug: string, glossary: Glossary) {
  // Card ids without hooks: the admin preview renders with react-dom/server outside the React
  // instance of the app, where useId has no dispatcher. A random prefix keeps two compiles on one
  // page (a lesson and its live note) apart.
  const prefix = `term-${Math.random().toString(36).slice(2, 8)}`;
  let count = 0;
  function Term({ children, of }: { children?: ReactNode; of?: string }) {
    const id = `${prefix}-${++count}`;
    const shown = plainText(children);
    const term = findTerm(glossary, of ?? shown);
    if (!term) {
      console.warn(`[glossary] ${offeringSlug}: "${of ?? shown}" is not in glossary.yaml`);
      return <span data-term-missing="">{children}</span>;
    }
    const lessonHref = term.lesson ? resolveLessonMdxHref(`lesson:${term.lesson}`, offeringSlug) : null;
    return (
      <>
        <button type="button" popoverTarget={id} className="glossary-term" title={term.ru} aria-haspopup="dialog">
          {children}
        </button>
        <span id={id} popover="auto" role="dialog" aria-label={term.en} className="glossary-card bg-white text-zinc-900">
          <span className="glossary-card-head">
            <strong lang="en">{names(term)}</strong>
            <button type="button" popoverTarget={id} popoverTargetAction="hide" className="glossary-card-close" aria-label="Закрыть">
              ×
            </button>
          </span>
          <span className="glossary-card-ru" lang="ru">
            {term.ru}
          </span>
          {term.note ? (
            <span className="glossary-card-note" lang="ru">
              {term.note}
            </span>
          ) : null}
          {lessonHref ? (
            <a href={lessonHref} className="glossary-card-link" lang="ru">
              Подробнее в уроке
            </a>
          ) : null}
        </span>
      </>
    );
  }

  /** Every term of the course (or of one section), by section, in the order of glossary.yaml. */
  function GlossaryList({ section }: { section?: string }) {
    const sections = glossarySections(glossary, section);
    if (!sections.length) return null;
    return (
      <div className="glossary-list">
        {sections.map((s) => (
          <section key={s.section ?? ""}>
            {s.section && section === undefined ? <h2 id={`glossary-${s.section.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>{s.section}</h2> : null}
            <dl>
              {s.terms.map((t) => (
                <div key={t.en} className="glossary-entry">
                  <dt lang="en">{names(t)}</dt>
                  <dd lang="ru">
                    {t.ru}
                    {t.note ? <span className="glossary-entry-note">{t.note}</span> : null}
                    {t.lesson ? (
                      <a href={resolveLessonMdxHref(`lesson:${t.lesson}`, offeringSlug)} className="glossary-entry-link">
                        урок
                      </a>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    );
  }

  return { Term, Glossary: GlossaryList };
}
