import type { ReactNode } from "react";

/**
 * A form's own words on a Russian page that has the "Show English" switch: both languages are in
 * the page, and app/globals.css shows the English one while the switch is on (`.en-switch`, set on
 * the page by app/s/... when it has English notes). On an English page, just the English words.
 */
export function Say({ lang, ru, en }: { lang: "en" | "ru"; ru: ReactNode; en: ReactNode }) {
  if (lang !== "ru") return <>{en}</>;
  return (
    <>
      <span className="ap-ru">{ru}</span>
      <span className="ap-en" lang="en">
        {en}
      </span>
    </>
  );
}
