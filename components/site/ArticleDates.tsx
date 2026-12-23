/** "May 1, 2026" / "1 мая 2026 г.". A calendar date has no time zone: read and written as UTC. */
function pageDate(date: string, language: "en" | "ru"): string {
  return new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-US", { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`));
}

/** When an article was published and last updated (`pages.<slug>.date` / `updated`, #47); nothing without them. */
export function ArticleDates({ date, updated, language }: { date?: string; updated?: string; language: "en" | "ru" }) {
  const ru = language === "ru";
  const shown = [
    ...(date ? [{ label: ru ? "Опубликовано" : "Published", date }] : []),
    ...(updated && updated !== date ? [{ label: ru ? "Обновлено" : "Updated", date: updated }] : []),
  ];
  if (!shown.length) return null;
  return (
    <p className="my-0 flex w-full flex-wrap gap-x-4">
      {shown.map((item) => (
        <span key={item.label}>
          {item.label} <time dateTime={item.date}>{pageDate(item.date, language)}</time>
        </span>
      ))}
    </p>
  );
}
