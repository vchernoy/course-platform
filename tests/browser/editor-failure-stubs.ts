// Server actions that throw, as a crashed or timed-out request does in the browser.
const fail = async (): Promise<never> => { throw new Error("An unexpected response was received from the server."); };
export const previewSiteMdxAction = fail, previewLessonMdxAction = fail;
export const saveSitePageDraftAction = fail, discardSitePageDraftAction = fail;
export const saveLessonDraftAction = fail, discardLessonDraftAction = fail, publishLessonDraftLocally = fail, summarizeLessonDraftAction = fail;
// /editor?draft&summary: the draft changes once while the owner reads its summary. With &slow, publishing takes a second and fails.
let summaries = 0;
// SHA-256 of "# Page", the text on the page: the editor sends the hash of what the owner sees.
const ON_PAGE = "998ddb14e7c8deb05bb22847b8b3f175680bf4072f1caa41d69772189441c608";
const works = () => new URLSearchParams(location.search).has("summary");
export const summarizeSitePageDraftAction = async (_site: string, _page: string, _author?: string, seen?: string) => {
  if (!works()) return fail();
  summaries++;
  return { ok: true, summary: { title: "Page", file: "pages/p.mdx", repo: null, lines: { added: summaries, removed: 0 }, calculators: [], check: { errors: [], warnings: [] }, sourceHash: `draft-${summaries}`, publishedHash: "h", ...(seen === ON_PAGE ? {} : { source: "Another text" }) } };
};
export const publishSitePageDraftLocally = async (_site: string, _page: string, _author?: string, sourceHash?: string) => {
  if (!works()) return fail();
  if (new URLSearchParams(location.search).has("slow")) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return { ok: false, error: "The repository refused the commit." };
  }
  return sourceHash === "draft-2" ? { ok: true, message: "Published." } : { ok: false, error: "The draft was saved again.", changed: true };
};
export const useRouter = () => ({ refresh() {} });
