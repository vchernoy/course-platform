"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { readerKeyPart } from "../../lib/active-inputs";

type Page = { href: string; title: string };
type Guide = { title: string; pages: { href: string; id: string }[] };
// One set per signed-in reader (`scope`, lib/reader-scope.ts), as for calculator values (#347).
// Signed-out readers keep the keys without it; nobody reads or changes another reader's.
const savedKey = (href: string, scope?: string) => "activepress:bookmark:v1:" + readerKeyPart(scope) + href;
const recentKey = (index: string, scope?: string) => "activepress:recent:v1:" + readerKeyPart(scope) + index;
export const readKey = (id: string, scope?: string) => "activepress:read:v1:" + readerKeyPart(scope) + id;
export const guidedHref = (href: string, title: string) => href + "#guide=" + encodeURIComponent(title);

function subscribe(refresh: () => void) {
  const signals = ["storage", "pageshow", "hashchange", "activepress-reader"];
  for (const signal of signals) window.addEventListener(signal, refresh);
  return () => { for (const signal of signals) window.removeEventListener(signal, refresh); };
}
function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    window.dispatchEvent(new Event("activepress-reader"));
    return true;
  } catch { return false; }
}
function recent(raw: string | null): string[] {
  if (!raw || raw.length > 16384) return [];
  try {
    const entries: unknown = JSON.parse(raw);
    return Array.isArray(entries) ? entries.slice(0, 6).filter(entry => typeof entry === "string") : [];
  } catch { return []; }
}

function useLocal(snapshot: () => string) {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export function ReaderShelf({ pages, ru, scope }: { pages: Page[]; ru: boolean; scope?: string }) {
  const [failed, setFailed] = useState(false);
  // The switch goes under the list when the page has a place for it there (site-routes.tsx).
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const attach = useCallback((section: HTMLElement | null) => {
    if (section) setFooter(document.getElementById("article-index-footer"));
  }, []);
  const snapshot = useLocal(() => JSON.stringify({
    saved: pages.filter(page => read(savedKey(page.href, scope)) === "1"),
    history: read(recentKey(location.pathname, scope)),
  }));
  if (!snapshot) return null;
  const { saved, history }: { saved: Page[]; history: string | null } = JSON.parse(snapshot);
  // Stored strings are never treated as links or titles. Resolve against currently visible cards only.
  const visited = recent(history).flatMap(path => pages.filter(page => page.href === path));
  const remember = (
    <label className="flex items-center gap-2 py-2 text-sm text-zinc-800">
      <input type="checkbox" className="size-5 shrink-0" checked={history !== null}
        onChange={e => setFailed(!save(recentKey(location.pathname, scope), e.currentTarget.checked ? "[]" : null))} />
      {ru ? "Запоминать шесть последних статей в этом браузере. Отключите, чтобы очистить список."
        : "Remember six recent articles in this browser. Uncheck to clear the list."}
    </label>
  );
  return (
    <section ref={attach} className="not-prose mt-3 text-sm">
      {saved.length > 0 && <h3 className="font-semibold">{ru ? "Закладки" : "Bookmarks"}</h3>}
      {saved.map(item => <div key={item.href} className="flex justify-between gap-2 py-1">
        <a className="text-blue-700 underline" href={item.href}>{item.title}</a>
        <button type="button" aria-label={(ru ? "Удалить · " : "Remove · ") + item.title}
          onClick={() => setFailed(!save(savedKey(item.href, scope), null))}>{ru ? "Удалить" : "Remove"}</button>
      </div>)}
      {visited.length > 0 && <>
        <h3 className="mt-2 font-semibold">{ru ? "Продолжить чтение" : "Continue reading"}</h3>
        {visited.map(item => <a key={item.href} className="block py-1 text-blue-700 underline" href={item.href}>{item.title}</a>)}
      </>}
      {footer ? createPortal(remember, footer) : remember}
      {failed && <p role="status">{ru ? "Не удалось сохранить" : "Could not save in this browser"}</p>}
    </section>
  );
}

export function ArticleReader({ page, index, guides, ru, scope }: {
  page: string; index: string; guides: Guide[]; ru: boolean; scope?: string;
}) {
  const [failed, setFailed] = useState(false);
  // Resolve the portal target after the sibling article has been committed.
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const attach = useCallback((button: HTMLButtonElement | null) => {
    if (button) setFooter(document.getElementById("article-reader-footer"));
  }, []);
  const snapshot = useLocal(() => {
    const guide = guides.find(path => location.hash === guidedHref("", path.title));
    return JSON.stringify({ title: guide?.title, saved: read(savedKey(page, scope)) === "1",
      done: guide?.pages.map(step => read(readKey(step.id, scope)) === "1") });
  });
  useEffect(() => {
    const key = recentKey(index, scope);
    const history = read(key);
    if (history !== null) save(key, JSON.stringify([page, ...recent(history).filter(h => h !== page)].slice(0, 6)));
  }, [page, index, scope]);
  if (!snapshot) return null;
  const { title, saved, done }: { title?: string; saved: boolean; done?: boolean[] } = JSON.parse(snapshot);
  const guide = guides.find(path => path.title === title);
  const position = guide?.pages.findIndex(step => step.href === page) ?? -1;
  const step = guide?.pages[position];
  const adjacent = (offset: number, label: string) => {
    const neighbor = guide?.pages[position + offset];
    return guide && neighbor && <a className="py-2 text-blue-700 underline" href={guidedHref(neighbor.href, guide.title)}>{label}</a>;
  };
  const controls = guide && step && done && (
    <nav className="my-2 w-full rounded-md bg-teal-50 p-3 text-sm text-teal-900" aria-label={guide.title}>
      <strong>{guide.title} · {position + 1} / {guide.pages.length}</strong>
      <progress className="block h-2 w-full accent-teal-700" aria-label={ru ? "Прочитано" : "Completed"}
        value={done.filter(Boolean).length} max={done.length} />
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        {adjacent(-1, ru ? "← Назад" : "← Previous")}
        <label className="flex items-center gap-2 py-2">
          <input type="checkbox" className="size-5" checked={done[position]}
            onChange={e => setFailed(!save(readKey(step.id, scope), e.currentTarget.checked ? "1" : null))} />
          {ru ? "Прочитано" : "Completed"}
        </label>
        {adjacent(1, ru ? "Далее →" : "Next →") ??
          <a className="py-2 text-blue-700 underline" href={index}>{ru ? "Все маршруты" : "All paths"}</a>}
      </div>
    </nav>
  );
  return <>
    <button ref={attach} type="button" className="min-h-10 text-blue-700 underline" aria-pressed={saved}
      onClick={() => setFailed(!save(savedKey(page, scope), saved ? null : "1"))}>
      {saved ? (ru ? "Убрать закладку" : "Remove bookmark") : (ru ? "В закладки" : "Bookmark")}
    </button>
    {failed && <span role="status">{ru ? "Не удалось сохранить" : "Could not save in this browser"}</span>}
    {controls}
    {controls && footer && createPortal(controls, footer)}
  </>;
}
