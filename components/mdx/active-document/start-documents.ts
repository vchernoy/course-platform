import type { SharePage } from "@/lib/active-scenario";
import { startLocalOptIn } from "./local-opt-in";
import { startMemoryOnly } from "./memory-only";
import { documentsIn, ownId } from "./page-blocks";
import { startRememberedBlock } from "./remembered-block";
import { startPlain } from "./session";

/** How the calculators of one block keep what the reader types, and under which names. */
type BlockOptions = {
  /** In the browser, for the next visit. */
  remembering: boolean;
  /** In this page only. */
  memoryOnly: boolean;
  /** With `memoryOnly`: on this device too, once the reader agrees. */
  localOptIn: boolean;
  /** The page, when its calculators can be shared with a link. */
  page?: SharePage;
  /** The page's path for links, for clearing what a sensitive calculator saved before. */
  sharePath?: string;
  revision?: string;
  scenario?: string;
  scope?: string;
  legacyPath?: string;
  carryOver: boolean;
  language?: "en" | "ru";
};

/** Makes the calculators of a block live. Each way of keeping inputs has its own module. Returns their cleanups. */
export function startDocuments(block: HTMLElement, options: BlockOptions): (() => void)[] {
  const { memoryOnly, localOptIn, scenario, language } = options;
  if (options.remembering) return startRememberedBlock(block, options);
  return documentsIn(block).map(doc => {
    if (!memoryOnly) return startPlain(doc);
    // A sensitive calculator whose ID isn't its own stays in memory.
    return localOptIn && scenario && ownId(doc) === scenario ? startLocalOptIn(doc, scenario, options) : startMemoryOnly(doc, language);
  });
}
