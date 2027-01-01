"use client";

import { enhanceSitePython } from "@/lib/site-python-client";
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { InputsScope, LegacyInputsPath, ScenarioPage } from "./LegacyInputsProvider";
import { cardOf, MEMORY_ATTR, PERSIST_ATTR } from "./active-document/page-blocks";
import { isAddressed } from "./active-document/remembered-block";
import { hasLink } from "./active-document/shared-link";
import { startDocuments } from "./active-document/start-documents";

/** Only a server-selected public article can enable sharing. */
export function ActiveDocumentClient({ html, className = "active-document", persist = false, revision, scenario, carryOver = false, highlightPython = false, memoryOnly = false, localOptIn = false, language }: {
  html: string; className?: string; persist?: boolean; revision?: string; scenario?: string;
  /** Site-only opt-out, distinct from passive/editor rendering. */
  memoryOnly?: boolean; localOptIn?: boolean; language?: "en" | "ru";
  /** Values saved by position may move to a new scenario ID: lessons only (lib/active-carry-over.ts). */
  carryOver?: boolean;
  /** Only a server-approved, explicitly requested site preview may set this. */
  highlightPython?: boolean;
}) {
  const root = useRef<HTMLFieldSetElement>(null);
  const legacyPath = useContext(LegacyInputsPath);
  const page = useContext(ScenarioPage);
  // When another person signs in without a full reload, the page refreshes with their scope: the
  // effect below saves pending edits under the previous key, then starts again from the author's HTML.
  const scope = useContext(InputsScope);
  const remembering = persist && !memoryOnly;
  const enabled = remembering && revision && page ? page : undefined;
  const localSharePath = localOptIn ? page?.path : undefined;
  // React may replace the authored HTML on an update before passive effects run.
  // Disable synchronously at that commit, but keep the expensive mount in the passive effect.
  useLayoutEffect(() => {
    if (root.current) root.current.disabled = true;
  }, [html, persist, remembering, legacyPath, enabled, revision, scenario, scope, carryOver, highlightPython, memoryOnly, localOptIn, language, localSharePath]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let cleanups: (() => void)[] = [];
    let started = false;
    function restart(host: HTMLFieldSetElement) {
      // No control may accept a reader edit until the new session and its listeners are ready.
      host.disabled = true;
      started = true;
      cleanups.forEach(done => done());
      host.innerHTML = html;
      cleanups = startDocuments(host, {
        remembering, memoryOnly, localOptIn, page: enabled, sharePath: localSharePath, revision, scenario, scope, legacyPath, carryOver, language,
      });
      if (highlightPython && !persist) cleanups.push(enhanceSitePython(host));
      host.disabled = false;
    }
    // In a closed card the document starts when the card is first opened: starting the dozens of a
    // catalog at once blocks a phone for seconds. A shared link starts and opens its own card.
    const card = cardOf(element);
    const waits = () => !!card && !card.open && !(enabled && isAddressed(element, enabled, { revision, scenario }));
    const onToggle = () => { if (!started && !waits()) restart(element); };
    // "toggle" comes a moment after the card opens, and starting draws the document again: a number typed in
    // between would be lost. So a click opens the card and starts the document in one step.
    const onClick = (event: MouseEvent) => {
      if (!card || card.open || started || event.defaultPrevented) return;
      if (!(event.target instanceof Element) || event.target.closest("summary")?.parentElement !== card) return;
      event.preventDefault();
      card.open = true;
      restart(element);
    };
    if (!waits()) restart(element);
    card?.addEventListener("click", onClick);
    card?.addEventListener("toggle", onToggle);
    let previous = enabled ? location.hash : "";
    const onHash = () => {
      if ((hasLink(previous) || hasLink(location.hash)) && (started || !waits())) restart(element);
      previous = location.hash;
    };
    if (enabled) window.addEventListener("hashchange", onHash);
    return () => {
      card?.removeEventListener("click", onClick);
      card?.removeEventListener("toggle", onToggle);
      window.removeEventListener("hashchange", onHash);
      cleanups.forEach(done => done());
      element.disabled = true;
      element.innerHTML = html;
    };
  }, [html, persist, remembering, legacyPath, enabled, revision, scenario, scope, carryOver, highlightPython, memoryOnly, localOptIn, language, localSharePath]);
  return <fieldset disabled role="presentation" data-active-shell="" className={className} ref={root} {...(remembering ? { [PERSIST_ATTR]: "" } : memoryOnly ? { [MEMORY_ATTR]: "" } : {})}
    data-active-opt-in={memoryOnly && localOptIn ? "" : undefined} data-scenario-revision={enabled ? revision : undefined} data-memory-revision={memoryOnly ? revision : undefined} data-scenario-id={remembering || memoryOnly ? scenario : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}
