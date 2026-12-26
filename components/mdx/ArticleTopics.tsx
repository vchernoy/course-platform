"use client";

import { ARTICLE_TAXONOMY_LIMITS, articleTopicMembership, matchesArticleTopics, type ArticleTaxonomy, type TopicMatch } from "@/lib/article-taxonomy";
import { Fragment, useCallback, useContext, useState } from "react";
import { InputsScope } from "./LegacyInputsProvider";
import { ReaderShelf } from "./ReaderShelf";
import { readingPaths, ReadingPaths } from "./ReadingPaths";

const normalize = (value: string) => value.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

type Group = { heading: HTMLElement; rows: HTMLElement[] };
type Topic = { id: string; label: string; count: number };

/** A paragraph of nothing but links to this page's topics says the same as the buttons that replace it. */
function topicLinks(el: Element | null, ids: Set<string>): HTMLElement | null {
  if (!(el instanceof HTMLParagraphElement)) return null;
  const links = Array.from(el.querySelectorAll("a"));
  const known = links.every(link => {
    const href = link.getAttribute("href") ?? "";
    try { return href.startsWith("#") && ids.has(decodeURIComponent(href.slice(1))); } catch { return false; }
  });
  const between = links.reduce((text, link) => text.replace(link.textContent, ""), el.textContent);
  return links.length > 1 && known && /^[\s·|,•]*$/.test(between) ? el : null;
}

/** Enhance only the ArticleRows already admitted by the server, under their existing h2s. */
export function ArticleTopics({ language, taxonomy }: { language: "en" | "ru"; taxonomy?: ArticleTaxonomy }) {
  const ru = language === "ru";
  // The `key` below starts both lists again when another person signs in without a full reload.
  const scope = useContext(InputsScope);
  const [pages, setPages] = useState<{ href: string; title: string }[]>([]);
  const [paths, setPaths] = useState<ReturnType<typeof readingPaths>>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selected, setSelected] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [matchMode, setMatchMode] = useState<TopicMatch>("all");
  const attach = useCallback((marker: HTMLDivElement | null) => {
    const search = marker?.querySelector<HTMLInputElement>("input[type=search]");
    const status = marker?.querySelector("output");
    const reset = marker?.querySelector<HTMLButtonElement>("[data-clear-filters]");
    const guides = marker?.querySelector<HTMLElement>("[data-guides]");
    const container = marker?.parentElement;
    if (!marker || !container || !status || !search || !reset || !guides) return;

    const groups: Group[] = [];
    for (let el = marker.nextElementSibling; el; el = el.nextElementSibling) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.matches("h2[id]")) groups.push({ heading: el, rows: [] });
      else if (el.hasAttribute("data-site-article-row")) groups.at(-1)?.rows.push(el);
    }
    const filled = groups.filter(group => group.rows.length);
    if (!filled.length) return;
    const cards = filled.flatMap(group => group.rows);
    const memberships = articleTopicMembership(taxonomy);
    const knownTags = new Set(taxonomy?.concepts.map(concept => concept.id));
    setPaths(readingPaths(cards));
    setPages(cards.flatMap(card => {
      const href = card.getAttribute("href");
      const title = card.getAttribute("aria-label");
      return href?.startsWith("/s/") && title ? [{ href, title }] : [];
    }));
    const index = new Map(cards.map(card => [card, normalize([
      card.getAttribute("aria-label"), card.innerText || card.textContent, card.dataset.keywords,
    ].join(" "))]));

    setTopics([
      { id: "", label: ru ? "Все" : "All", count: cards.length },
      ...filled.map(({ heading, rows }) => ({ id: heading.id, label: heading.textContent.trim(), count: rows.length })),
    ]);
    const jumps = topicLinks(marker.previousElementSibling, new Set(filled.map(group => group.heading.id)));
    if (jumps) jumps.style.display = "none";
    marker.hidden = false;
    let topic = "";
    let tags: string[] = [];
    let mode: TopicMatch = "all";

    const filter = () => {
      const words = normalize(search.value).split(" ").filter(Boolean);
      let count = 0;
      const seen = new Set<string>();
      for (const { heading, rows } of groups) {
        let hits = 0;
        for (const row of rows) {
          const href = row.getAttribute("href") ?? "";
          const show = (!topic || heading.id === topic) &&
            words.every(word => index.get(row)?.includes(word)) &&
            matchesArticleTopics(memberships.get(href), tags, mode) &&
            (!tags.length || !seen.has(href));
          if (show && tags.length) seen.add(href);
          // The article grid can override the native hidden attribute.
          row.style.display = show ? "" : "none";
          if (show) hits++;
        }
        heading.style.display = hits ? "" : "none";
        heading.dataset.count = String(hits);
        count += hits;
      }
      const filtered = !!topic || !!search.value || tags.length > 0;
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
      topic = "";
      tags = [];
      mode = "all";
      setSelected(topic);
      setSelectedTags(tags);
      setMatchMode(mode);
      filter();
    };
    const pick = (event: MouseEvent) => {
      const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>("button[data-topic],button[data-taxonomy-tag],button[data-taxonomy-mode]");
      if (!button || button.disabled) return;
      const tag = button.dataset.taxonomyTag;
      const newMode = button.dataset.taxonomyMode;
      if (tag !== undefined && knownTags.has(tag)) {
        if (tags.includes(tag)) tags = tags.filter(id => id !== tag);
        else if (tags.length < ARTICLE_TAXONOMY_LIMITS.selection) tags = [...tags, tag];
        else return;
        setSelectedTags(tags);
      } else if (newMode === "all" || newMode === "any") {
        mode = newMode;
        setMatchMode(mode);
      } else if (button.dataset.topic !== undefined) {
        topic = button.dataset.topic;
        setSelected(topic);
      } else return;
      change();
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
    marker.addEventListener("click", pick);
    container.addEventListener("click", click);
    window.addEventListener("hashchange", hashChange);
    return () => {
      reset.removeEventListener("click", clear);
      search.removeEventListener("input", change);
      marker.removeEventListener("click", pick);
      container.removeEventListener("click", click);
      window.removeEventListener("hashchange", hashChange);
      clear();
      for (const { heading } of groups) delete heading.dataset.count;
      if (jumps) jumps.style.display = "";
      marker.hidden = true;
    };
  }, [ru, taxonomy]);

  const searchLabel = ru ? "Поиск по статьям" : "Search articles";
  return (
    <div ref={attach} data-site-article-topics="" hidden>
      <input type="search" autoComplete="off" maxLength={120} aria-label={searchLabel} placeholder={searchLabel}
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
      {taxonomy && <div data-site-taxonomy="" className="my-3 min-w-0 rounded-lg border border-zinc-200 p-3">
        <div className="text-sm font-semibold">{ru ? "Темы статей" : "Article tags"}</div>
        <div className="text-xs text-zinc-600">{ru ? "Включая подтемы. Числа: все статьи индекса по теме." : "Includes subtopics. Counts: all index articles per tag."}</div>
        <div role="group" aria-label={ru ? "Совпадение тем" : "Tag matching"} className="my-2 flex flex-wrap gap-2">
          {(["all", "any"] as const).map(mode => <button key={mode} type="button" data-taxonomy-mode={mode}
            aria-pressed={matchMode === mode} className="min-h-10 rounded-lg border border-zinc-300 px-3 py-1 text-sm aria-pressed:border-blue-700 aria-pressed:bg-blue-700 aria-pressed:text-white">
            {mode === "all" ? (ru ? "Все выбранные" : "All selected") : (ru ? "Любая выбранная" : "Any selected")}
          </button>)}
        </div>
        <div role="group" aria-label={ru ? "Темы статей" : "Article tags"} className="flex min-w-0 flex-wrap gap-2">
          {taxonomy.concepts.map(({ id, label, count }) => <button key={id} type="button" data-taxonomy-tag={id}
            aria-pressed={selectedTags.includes(id)} disabled={selectedTags.length >= ARTICLE_TAXONOMY_LIMITS.selection && !selectedTags.includes(id)}
            className="min-h-10 max-w-full wrap-break-word rounded-full border border-zinc-300 px-3 py-1 text-sm aria-pressed:border-blue-700 aria-pressed:bg-blue-700 aria-pressed:text-white disabled:opacity-50">
            {label} <span className="opacity-75">{count}</span>
          </button>)}
        </div>
      </div>}
      <output className="mr-3 text-sm" />
      <button type="button" data-clear-filters="" hidden className="text-sm underline">{ru ? "Сбросить фильтры" : "Clear filters"}</button>
      <div data-guides="">
        <Fragment key={scope ?? ""}>
          {paths.length > 0 && <ReadingPaths paths={paths} ru={ru} scope={scope} />}
          {pages.length > 0 && <ReaderShelf pages={pages} ru={ru} scope={scope} />}
        </Fragment>
      </div>
    </div>
  );
}
