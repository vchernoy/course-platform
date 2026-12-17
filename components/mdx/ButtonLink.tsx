import type { ReactNode } from "react";

/**
 * Call-to-action links for site pages: `<Buttons>` lays them out in a row (stacked on phones),
 * `<Button href="#notify-me">` is a dark button, `<Button href="/s/…" secondary>` an outlined one.
 * Only same-site paths (`/…`), anchors (`#…`) and https links: anything else renders as text.
 */
export function Buttons({ children }: { children?: ReactNode }) {
  return <div className="not-prose my-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">{children}</div>;
}

export function safeButtonHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const h = href.trim();
  if (/^#[\p{L}\p{M}\p{N}_-]+$/u.test(h)) return h;
  if (/^\/(?!\/)[^\s\\]*$/.test(h)) return h;
  if (/^https:\/\/[^\s\\]+$/.test(h)) return h;
  return null;
}

export function Button({ href, secondary, children, preview }: { href?: unknown; secondary?: unknown; children?: ReactNode; preview?: boolean }) {
  const target = safeButtonHref(href);
  if (!target) {
    return preview ? (
      <span className="rounded-md border border-dashed border-zinc-400 p-3 text-sm">
        [Button: missing or invalid href] {children}
      </span>
    ) : <span>{children}</span>;
  }
  const outlined = secondary === true || secondary === "" || secondary === "true";
  // Backgrounds use the classes the page themes already remap (app/styles.css); the label color and
  // underline are set there per theme, since page links (.lesson-mdx a) would win over utilities.
  const cls = outlined
    ? "ap-button ap-button-secondary inline-flex justify-center rounded-lg bg-white px-5 py-2.5 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-50"
    : "ap-button ap-button-primary inline-flex justify-center rounded-lg bg-zinc-900 px-5 py-2.5 text-sm font-medium hover:bg-zinc-800";
  const external = target.startsWith("https://");
  return (
    <a href={target} className={cls} {...(external ? { rel: "noopener" } : {})}>
      {children}
    </a>
  );
}
