"use client";

import { useCallback, useState } from "react";
import { ReaderShelf } from "./ReaderShelf";
import { readingPaths, ReadingPaths } from "./ReadingPaths";

const normalize = (value: string) => value.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

type Group = { heading: HTMLElement; rows: HTMLElement[] };

/** Enhance only the ArticleRows already admitted by the server, under their existing h2s. */
export function ArticleTopics({ language }: { language: "en" | "ru" }) {
  const ru = language === "ru";
  const [pages, setPages] = useState<{ href: string; title: string }[]>([]);
  const [paths, setPaths] = useState<ReturnType<typeof readingPaths>>([]);
  const attach = useCallback((marker: HTMLDivElement | null) => {
    const select = marker?.querySelector("select");
    const search = marker?.querySelector<HTMLInputElement>("input[type=search]");
    const status = marker?.querySelector("output");
    const reset = marker?.querySelector("button");
    const guides = marker?.querySelector<HTMLElement>("[data-guides]");
    const container = marker?.parentElement;
    if (!marker || !select || !container || !status || !search || !reset || !guides) return;

    const groups: Group[] = [];
    for (let el = marker.nextElementSibling; el; el = el.nextElementSibling) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.matches("h2[id]")) groups.push({ heading: el, rows: [] });
      else if (el.hasAttribute("data-site-article-row")) groups.at(-1)?.rows.push(el);
    }
    const topics = groups.filter(group => group.rows.length);
    if (!topics.length) return;
    const cards = topics.flatMap(group => group.rows);
    setPaths(readingPaths(cards));
    setPages(cards.flatMap(card => {
      const href = card.getAttribute("href");
      const title = card.getAttribute("aria-label");
      return href?.startsWith("/s/") && title ? [{ href, title }] : [];
    }));
    const index = new Map(cards.map(card => [card, normalize([
      card.getAttribute("aria-label"), card.innerText || card.textContent, card.dataset.keywords,
    ].join(" "))]));

    const total = topics.reduce((count, group) => count + group.rows.length, 0);
    select.add(new Option(`${ru ? "Все темы" : "All topics"} (${total})`, ""));
    for (const { heading, rows } of topics) {
      select.add(new Option(`${heading.textContent.trim()} (${rows.length})`, heading.id));
    }
    marker.hidden = false;

    const filter = () => {
      const words = normalize(search.value).split(" ").filter(Boolean);
      let count = 0;
      for (const { heading, rows } of groups) {
        let hits = 0;
        for (const row of rows) {
          const show = (!select.value || heading.id === select.value) &&
            words.every(word => index.get(row)?.includes(word));
          // The article grid can override the native hidden attribute.
          row.style.display = show ? "" : "none";
          if (show) hits++;
        }
        heading.style.display = hits ? "" : "none";
        count += hits;
      }
      const filtered = !!select.value || !!search.value;
      reset.hidden = !filtered;
      guides.hidden = filtered;
      status.textContent = !filtered ? "" : count
        ? (ru ? "Статей найдено " : "Articles found ") + count
        : (ru ? "Ничего не найдено" : "No articles found");
    };
    filter();
    // A jump updates location synchronously but can deliver hashchange after the
    // reader has already chosen another topic. A newer selection takes priority.
    let selectedAt: string | undefined;
    const change = () => {
      selectedAt = window.location.href;
      filter();
    };
    const clear = () => {
      search.value = "";
      select.value = "";
      filter();
    };
    const reveal = (hash: string) => {
      if (!hash) return;
      let id: string;
      try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
      if (groups.some(group => group.heading.id === id && group.heading.style.display === "none")) clear();
    };
    // Reveal the heading before native scrolling, even on a repeat click on the same hash.
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href^="#"]');
      if (link) reveal(link.hash);
    };
    const hashChange = () => {
      if (selectedAt === window.location.href) return;
      selectedAt = undefined;
      reveal(window.location.hash);
    };
    reset.addEventListener("click", clear);
    search.addEventListener("input", change);
    select.addEventListener("change", change);
    container.addEventListener("click", click);
    window.addEventListener("hashchange", hashChange);
    return () => {
      reset.removeEventListener("click", clear);
      search.removeEventListener("input", change);
      select.removeEventListener("change", change);
      container.removeEventListener("click", click);
      window.removeEventListener("hashchange", hashChange);
      clear();
      marker.hidden = true;
      select.replaceChildren();
    };
  }, [ru]);

  return (
    <div ref={attach} hidden>
      <div className="not-prose grid gap-3 sm:grid-cols-2">
        <label className="min-w-0">
          <span className="mb-1 block text-sm font-medium">{ru ? "Тема" : "Topic"}</span>
          <select className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-zinc-800" />
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-sm font-medium">{ru ? "Поиск по статьям" : "Search articles"}</span>
          <input type="search" autoComplete="off" maxLength={120}
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-zinc-800" />
        </label>
      </div>
      <output className="mr-3 text-sm" />
      <button type="button" hidden className="text-sm underline">{ru ? "Сбросить фильтры" : "Clear filters"}</button>
      <div data-guides="">
        {paths.length > 0 && <ReadingPaths paths={paths} ru={ru} />}
        {pages.length > 0 && <ReaderShelf pages={pages} ru={ru} />}
      </div>
    </div>
  );
}
