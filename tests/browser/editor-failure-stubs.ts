// Server actions that throw, as a crashed or timed-out request does in the browser.
const fail = async (): Promise<never> => { throw new Error("An unexpected response was received from the server."); };
export const previewSiteMdxAction = fail, previewLessonMdxAction = fail;
export const saveSitePageDraftAction = fail, discardSitePageDraftAction = fail;
export const saveLessonDraftAction = fail, discardLessonDraftAction = fail, publishLessonDraftLocally = fail, summarizeLessonDraftAction = fail;
// /editor?draft&summary: the draft changes once while the owner reads its summary.
let summaries = 0;
const works = () => new URLSearchParams(location.search).has("summary");
export const summarizeSitePageDraftAction = async () => {
  if (!works()) return fail();
  summaries++;
  return { ok: true, summary: { title: "Page", file: "pages/p.mdx", repo: null, lines: { added: summaries, removed: 0 }, calculators: [], check: { errors: [], warnings: [] }, sourceHash: `draft-${summaries}`, publishedHash: "h" } };
};
export const publishSitePageDraftLocally = async (_site: string, _page: string, _author?: string, sourceHash?: string) => {
  if (!works()) return fail();
  return sourceHash === "draft-2" ? { ok: true, message: "Published." } : { ok: false, error: "The draft was saved again.", changed: true };
};
export const useRouter = () => ({ refresh() {} });
