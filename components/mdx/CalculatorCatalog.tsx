"use client";

import { useCallback, useState } from "react";
import { CATALOG_CARD } from "./CatalogCard";

const normalize = (value: string) => value.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
type Topic = { id: string; label: string; count: number };
type Card = { element: HTMLElement; search: string };
type Group = { heading: HTMLElement; cards: Card[] };

/** Enhance the server-rendered catalog without remounting any ActiveDocument. */
export function CalculatorCatalog({ language }: { language: "en" | "ru" }) {
  const ru = language === "ru";
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selected, setSelected] = useState("");
  const attach = useCallback((marker: HTMLDivElement | null) => {
    const search = marker?.querySelector<HTMLInputElement>("input[type=search]");
    const status = marker?.querySelector("output");
    const reset = marker?.querySelector<HTMLButtonElement>("button[data-clear]");
    const container = marker?.parentElement;
    if (!marker || !search || !status || !reset || !container) return;

    const groups: Group[] = [];
    for (let el = marker.nextElementSibling; el; el = el.nextElementSibling) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.matches("h2[id]")) groups.push({ heading: el, cards: [] });
      else if (el.hasAttribute("data-active-document-block")) {
        const group = groups.at(-1);
        // Only index authored controls and article links, not the serialized Calc program.
        const controls = el.querySelector("fieldset.active-controls");
        if (!group || !controls) continue;
        const links = Array.from(controls.querySelectorAll("a[href]"), link => link.getAttribute("href"));
        group.cards.push({ element: el, search: normalize([
          group.heading.textContent, controls.textContent, ...links,
        ].join(" ")) });
      }
    }
    const filled = groups.filter(group => group.cards.length);
    const total = filled.reduce((sum, group) => sum + group.cards.length, 0);
    if (!total) return;
    setTopics([
      { id: "", label: ru ? "Все" : "All", count: total },
      ...filled.map(({ heading, cards }) => ({ id: heading.id, label: heading.textContent.trim(), count: cards.length })),
    ]);
    setSelected("");
    marker.hidden = false;
    let topic = "";

    const filter = () => {
      const words = normalize(search.value).split(" ").filter(Boolean);
      let count = 0;
      let shown: HTMLElement | undefined;
      for (const { heading, cards } of filled) {
        let hits = 0;
        for (const { element, search: index } of cards) {
          const show = (!topic || heading.id === topic) && words.every(word => index.includes(word));
          element.hidden = !show;
          if (!show) continue;
          hits++;
          shown = element;
        }
        heading.hidden = hits === 0;
        heading.dataset.count = String(hits);
        count += hits;
      }
      // The one calculator that a search finds opens at once.
      const card = words.length && count === 1 ? shown?.querySelector<HTMLDetailsElement>("details." + CATALOG_CARD) : null;
      if (card) card.open = true;
      const filtered = !!topic || !!search.value;
      reset.hidden = !filtered;
      status.textContent = !filtered ? "" : count
        ? (ru ? "Калькуляторов найдено: " : "Calculators found: ") + count
        : (ru ? "Ничего не найдено" : "No calculators found");
    };
    const clear = () => {
      search.value = "";
      topic = "";
      setSelected("");
      filter();
    };
    let selectedAt: string | undefined;
    const change = () => {
      selectedAt = window.location.href;
      filter();
    };
    const pick = (event: MouseEvent) => {
      const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>("button[data-topic]");
      if (!button) return;
      topic = button.dataset.topic ?? "";
      setSelected(topic);
      change();
    };
    const reveal = (hash: string) => {
      let id: string;
      try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
      if (filled.some(group => group.heading.id === id && group.heading.hidden)) clear();
    };
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href^="#"]');
      if (link) reveal(link.hash);
    };
    const hashChange = () => {
      if (selectedAt === window.location.href) return;
      selectedAt = undefined;
      reveal(window.location.hash);
    };

    filter();
    search.addEventListener("input", change);
    reset.addEventListener("click", clear);
    marker.addEventListener("click", pick);
    container.addEventListener("click", click);
    window.addEventListener("hashchange", hashChange);
    return () => {
      search.removeEventListener("input", change);
      reset.removeEventListener("click", clear);
      marker.removeEventListener("click", pick);
      container.removeEventListener("click", click);
      window.removeEventListener("hashchange", hashChange);
      for (const { heading, cards } of filled) {
        heading.hidden = false;
        delete heading.dataset.count;
        for (const { element } of cards) element.hidden = false;
      }
      search.value = "";
      marker.hidden = true;
    };
  }, [ru]);

  const label = ru ? "Поиск по калькуляторам" : "Search calculators";
  return (
    <div ref={attach} data-calculator-catalog="" hidden>
      <input type="search" autoComplete="off" maxLength={120} aria-label={label} placeholder={label}
        className="w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2.5 text-base text-zinc-800 placeholder:text-zinc-500" />
      <div role="group" aria-label={ru ? "Тема" : "Topic"}
        className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {topics.map(({ id, label, count }) => (
          <button key={id} type="button" data-topic={id} aria-pressed={id === selected}
            className="min-h-9 shrink-0 rounded-full border border-zinc-300 bg-white px-3.5 py-1 text-sm text-zinc-700 hover:border-zinc-400 aria-pressed:border-blue-700 aria-pressed:bg-blue-700 aria-pressed:text-white">
            {label} <span className="opacity-75">{count}</span>
          </button>
        ))}
      </div>
      <output className="mr-3 text-sm" />
      <button type="button" data-clear="" hidden className="text-sm underline">{ru ? "Сбросить фильтры" : "Clear filters"}</button>
    </div>
  );
}
