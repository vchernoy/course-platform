"use client";

import { useEffect, useRef } from "react";

type Group = { heading: HTMLElement; rows: HTMLElement[] };

/** Enhance only the ArticleRows already admitted by the server, under their existing h2s. */
export function ArticleTopics({ language }: { language: "en" | "ru" }) {
  const label = useRef<HTMLLabelElement>(null);
  useEffect(() => {
    const marker = label.current;
    const select = marker?.querySelector("select");
    const container = marker?.parentElement;
    if (!marker || !select || !container) return;

    const groups: Group[] = [];
    for (let el = marker.nextElementSibling; el; el = el.nextElementSibling) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.matches("h2[id]")) groups.push({ heading: el, rows: [] });
      else if (el.hasAttribute("data-site-article-row")) groups.at(-1)?.rows.push(el);
    }
    const topics = groups.filter(group => group.rows.length);
    if (topics.length < 2) return;

    const total = topics.reduce((count, group) => count + group.rows.length, 0);
    select.add(new Option(`${language === "ru" ? "Все темы" : "All topics"} (${total})`, ""));
    for (const { heading, rows } of topics) {
      select.add(new Option(`${heading.textContent.trim()} (${rows.length})`, heading.id));
    }
    marker.hidden = false;

    function filter(id: string) {
      for (const { heading, rows } of groups) {
        const hide = id && heading.id !== id;
        // ArticleRow uses display:grid, which can override the native hidden attribute.
        for (const node of [heading, ...rows]) node.style.display = hide ? "none" : "";
      }
    }
    // A jump updates location synchronously but can deliver hashchange after the
    // reader has already chosen another topic. A newer selection takes priority.
    let selectedAt: string | undefined;
    const change = () => {
      selectedAt = window.location.href;
      filter(select.value);
    };
    function reveal(hash: string) {
      if (!select?.value || !hash) return;
      let id: string;
      try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
      if (id !== select.value && groups.some(group => group.heading.id === id)) {
        select.value = "";
        filter("");
      }
    }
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
    select.addEventListener("change", change);
    container.addEventListener("click", click);
    window.addEventListener("hashchange", hashChange);
    return () => {
      select.removeEventListener("change", change);
      container.removeEventListener("click", click);
      window.removeEventListener("hashchange", hashChange);
      filter("");
      marker.hidden = true;
      select.replaceChildren();
    };
  }, [language]);

  return (
    <label ref={label} hidden>
      <span className="mb-1 block text-sm font-medium">{language === "ru" ? "Тема" : "Topic"}</span>
      <select className="max-w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-zinc-800" />
    </label>
  );
}
