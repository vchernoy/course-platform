import { carryOverOldValues } from "@/lib/active-carry-over";
import { readScenario, type SharePage } from "@/lib/active-scenario";
import { browserStorage } from "./browser-storage";
import { documentsIn, numberedDocuments, openCard, ownId, pageIds, remembersInputs, reportsLinkErrors } from "./page-blocks";
import { startRemembered } from "./remembered";
import { savedPlace } from "./saved-inputs";
import { accepts, authoredDefaults, startPlain } from "./session";
import { hasLink, isAmbiguous, isKnown, linksTo, shareBlock, type BlockIds } from "./shared-link";
import { startTemporary } from "./temporary";

/** Runs with the page's first block, before any of them reads or clears a saved position. */
function carryOverToIds(docs: HTMLElement[], scope?: string) {
  try {
    const store = browserStorage();
    if (store) carryOverOldValues(store, window.location.pathname, docs.map(doc => ({
      id: ownId(doc),
      fields: () => authoredDefaults(doc).keys(),
      accepts: values => accepts(doc, values),
    })), scope);
  } catch {
    // Blocked or full storage: the blocks start from the author's values.
  }
}

function showInvalidLink(block: HTMLElement, language?: "en" | "ru") {
  openCard(block);
  const note = document.createElement("p");
  note.setAttribute("role", "status");
  note.textContent = language === "ru" ? "Ссылка устарела или содержит ошибку. Присланные значения не применены."
    : "This link is invalid or out of date. Shared values were not applied.";
  block.prepend(note);
}

/**
 * Starts the calculators of a block that remembers its inputs: from the shared link in the address if it
 * is for this block, otherwise from the reader's saved values. Returns their cleanups.
 */
export function startRememberedBlock(block: HTMLElement, { revision, scenario, page, legacyPath, scope, carryOver, language }: BlockIds & {
  /** Only on a page with sharing. */
  page?: SharePage;
  legacyPath?: string;
  scope?: string;
  carryOver?: boolean;
  language?: "en" | "ru";
}): (() => void)[] {
  const docs = documentsIn(block);
  const positions = numberedDocuments();
  if (carryOver) carryOverToIds(positions.filter(remembersInputs), scope);
  const ids = pageIds();
  const link = page && hasLink(location.hash) ? page : undefined;
  const received = link ? readScenario(link.path, location.hash) : null;
  const known = received && isKnown(received, ids);
  const incoming = known && linksTo(received, { revision, scenario }) ? received : undefined;
  const ambiguous = isAmbiguous({ scenario }, docs.length, ids);
  const share = shareBlock(page, { revision, scenario }, docs.length, ids);
  let invalid = link && !known && reportsLinkErrors(block);
  const cleanups = docs.map((doc) => {
    if (ambiguous) {
      if (incoming) invalid = true;
      return startPlain(doc);
    }
    const place = savedPlace(window.location.pathname, legacyPath, scenario ?? positions.indexOf(doc), scope);
    if (incoming) {
      openCard(block);
      const cleanup = share && startTemporary(doc, incoming, { share, place });
      if (cleanup) return cleanup;
      invalid = true;
    }
    return startRemembered(doc, { place, share, scope, language });
  });
  if (invalid) showInvalidLink(block, language);
  return cleanups;
}

/** Whether the address has a shared calculation that this block must show, or whose error it must report (the first block does). */
export function isAddressed(block: HTMLElement, page: SharePage, ids: BlockIds): boolean {
  if (!hasLink(location.hash)) return false;
  const received = readScenario(page.path, location.hash);
  return (!!received && linksTo(received, ids)) || reportsLinkErrors(block);
}
