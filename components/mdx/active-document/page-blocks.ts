/** Finds the calculators of the page and reads what their blocks say about themselves, in the attributes that ActiveDocumentClient renders. */
import { CATALOG_CARD } from "../CatalogCard";
import type { PageIds } from "./shared-link";

/** Roots whose blocks remember reader inputs; their order on the page numbers the blocks. */
export const PERSIST_ATTR = "data-active-persist";
export const MEMORY_ATTR = "data-active-memory-only";

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

export const documentsIn = (block: HTMLElement) => [...block.querySelectorAll<HTMLElement>(".active-doc")];

/** All calculators that count when saved values are numbered by position. */
export const numberedDocuments = () => all(`[${PERSIST_ATTR}] .active-doc, [${MEMORY_ATTR}] .active-doc`);

export const remembersInputs = (doc: HTMLElement) => doc.closest(`[${PERSIST_ATTR}]`) !== null;

const scenarioIds = () => all("[data-scenario-id]").map(block => block.dataset.scenarioId);

/** The ID of the block this calculator is in, when it names this calculator alone. */
export function ownId(doc: HTMLElement): string | undefined {
  const block = doc.closest<HTMLElement>("[data-scenario-id]");
  const id = block?.dataset.scenarioId;
  return id && documentsIn(block).length === 1 && scenarioIds().filter(other => other === id).length === 1 ? id : undefined;
}

export const pageIds = (): PageIds => ({
  scenarios: scenarioIds(),
  linkable: all("[data-scenario-revision]").map(({ dataset }) => ({ revision: dataset.scenarioRevision, scenario: dataset.scenarioId })),
  memoryRevisions: all("[data-memory-revision]").map(block => block.dataset.memoryRevision),
});

/** The first block that can have a link reports an error in the address. */
export const reportsLinkErrors = (block: HTMLElement) => document.querySelector("[data-scenario-revision]") === block;

/** The closed card of a calculator catalog around this document, if it is in one (CatalogCard.tsx). */
export const cardOf = (element: HTMLElement) => element.closest<HTMLDetailsElement>("details." + CATALOG_CARD);
export function openCard(element: HTMLElement) {
  const card = cardOf(element);
  if (card) card.open = true;
}
