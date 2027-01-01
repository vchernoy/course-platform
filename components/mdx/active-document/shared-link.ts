/**
 * Which calculator of the page a shared link is for, and which calculators may offer links. A link
 * that could mean two calculators means none.
 */
import type { Scenario, SharePage } from "@/lib/active-scenario";
import type { ShareBlock } from "../scenario-controls";

/** One block: the revision of its rendered text and its ID, if the author gave it one. */
export type BlockIds = { revision?: string; scenario?: string };

/** What the blocks of the page say about themselves. */
export type PageIds = {
  /** The IDs of all blocks, in page order. */
  scenarios: (string | undefined)[];
  /** The blocks of a page with sharing that remember their inputs. */
  linkable: BlockIds[];
  /** The revisions of memory-only blocks. */
  memoryRevisions: (string | undefined)[];
};

export const hasLink = (hash: string) => hash.startsWith("#state=");

const once = <T>(list: readonly T[], is: (item: T) => boolean) => list.filter(is).length === 1;

// v2 never falls back to a revision, DOM position, or an input-name similarity match.
// Older links have no authored ID. Require their exact revision to remain unique.
const uniqueScenario = (page: PageIds, scenario: string) => once(page.linkable, block => block.scenario === scenario);
const uniqueRevision = (page: PageIds, revision: string) => once(page.linkable, block => block.revision === revision);

// Old positional links must not land in a different, still-shareable block with
// the same document revision as an opted-out block. Keep that revision inert.
const reserved = (page: PageIds, revision: string) => page.memoryRevisions.includes(revision);

/** Whether the link names this block. */
export const linksTo = ({ target, revision }: Scenario, block: BlockIds) =>
  target ? target.scenario === block.scenario : revision === block.revision;

/** Whether the link names exactly one block of the page. */
export const isKnown = ({ target, revision }: Scenario, page: PageIds) =>
  target ? uniqueScenario(page, target.scenario) : !reserved(page, revision) && uniqueRevision(page, revision);

/** Whether the block's ID can't tell its calculator from another one: then it neither saves nor shares. */
export const isAmbiguous = ({ scenario }: BlockIds, documents: number, page: PageIds) =>
  !!scenario && (documents !== 1 || !once(page.scenarios, id => id === scenario));

/** What a link to this block needs; undefined when the block can't have one. */
export function shareBlock(share: SharePage | undefined, { revision, scenario }: BlockIds, documents: number, page: PageIds): ShareBlock | undefined {
  if (!share || !revision || documents !== 1 || isAmbiguous({ scenario }, documents, page)) return undefined;
  // An unnamed block can offer only a v1 link; don't offer a link that the
  // receiver will refuse. A uniquely named v2 block can still share safely.
  const single = scenario ? uniqueScenario(page, scenario) : uniqueRevision(page, revision) && !reserved(page, revision);
  return single ? { ...share, revision, scenario } : undefined;
}
