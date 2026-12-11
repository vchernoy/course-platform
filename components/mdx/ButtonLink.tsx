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
  if (/^#[\w-]+$/.test(h)) return h;
  if (/^\/(?!\/)[^\s\\]*$/.test(h)) return h;
  if (/^https:\/\/[^\s\\]+$/.test(h)) return h;
  return null;
}

export function Button({ href, secondary, children }: { href?: unknown; secondary?: unknown; children?: ReactNode }) {
  const target = safeButtonHref(href);
  if (!target) return <span>{children}</span>;
  const outlined = secondary === true || secondary === "" || secondary === "true";
  // Colors in app/globals.css (.ap-button): page links (.lesson-mdx a) would win over utility classes.
  const cls = `ap-button ${outlined ? "ap-button-secondary" : "ap-button-primary"} inline-flex justify-center rounded-lg px-5 py-2.5 text-sm font-medium`;
  const external = target.startsWith("https://");
  return (
    <a href={target} className={cls} {...(external ? { rel: "noopener" } : {})}>
      {children}
    </a>
  );
}
