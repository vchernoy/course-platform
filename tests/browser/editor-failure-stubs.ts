// Server actions that throw, as a crashed or timed-out request does in the browser.
const fail = async (): Promise<never> => { throw new Error("An unexpected response was received from the server."); };
export const previewLessonMdxAction = fail;
export const saveLessonDraftAction = fail, discardLessonDraftAction = fail, publishLessonDraftLocally = fail, summarizeLessonDraftAction = fail;
const has = (name: string) => new URLSearchParams(location.search).has(name);
// /editor?previews: the preview shows the text it was asked for. /editor?refuse: a save and a discard are answered with a reason.
// With &hold-previews, each one is answered only once the test calls finishPreview() with its text.
const held = new Map<string, () => void>();
Object.assign(window, { finishPreview: (source: string) => held.get(source)!() });
export const previewSiteMdxAction = async (_site: string, _page: string, source: string) => {
  if (!has("previews")) return fail();
  if (has("hold-previews")) await new Promise<void>((resolve) => held.set(source, resolve));
  return { ok: true, html: `<p>Preview of ${source}</p>` };
};
const REFUSED = { ok: false, error: "Your account can’t edit this page now." };

// What the server has: with /editor?draft a saved draft that can be published.
export type OnServer = { source: string; draftAt: string | null };
let current: OnServer = { source: has("starter-text") || has("prefocus-starter") ? "One\n\nTwo\n" : "# Page", draftAt: has("draft") ? "2027-01-01" : null };
export const onServer = () => current;
// /editor?reload: saving works, and a refresh of the page shows what the server has, but only once
// the test calls finishReload() (a slow server). Without it, a refresh does nothing.
let showPage: (next: Promise<OnServer>) => void = () => undefined;
export const onRefresh = (show: typeof showPage) => void (showPage = show);
export const useRouter = () => ({
  refresh() {
    if (has("reload")) showPage(new Promise((resolve) => Object.assign(window, { finishReload: () => resolve(current) })));
  },
});
// Every new version of the draft has a date of its own.
let saves = 1;
const saveDraft = (source: string) => void (current = { source, draftAt: `2027-01-0${++saves}` });
const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");
// With &hold, a save or a discard ends only once the test calls finishSave() or finishDiscard(). otherTab() saves in another tab.
Object.assign(window, { otherTab: saveDraft, savedDraft: () => current.source });
export const saveSitePageDraftAction = async (_site: string, _page: string, source: string, seen?: { sourceHash: string; publishedHash: string | null }) => {
  if (has("refuse")) return REFUSED;
  if (!has("reload")) return fail();
  if (has("hold")) await new Promise<void>((resolve) => Object.assign(window, { finishSave: resolve }));
  // As lib/drafts/draft-status.ts does; "h" is the published file's hash (editor-entry.tsx).
  if (seen && (current.draftAt ? (await sha256(current.source)) !== seen.sourceHash : seen.publishedHash !== "h")) return { ok: false, changed: true, error: "Saved in another tab." };
  saveDraft(source);
  return { ok: true };
};
export const discardSitePageDraftAction = async () => {
  if (has("refuse")) return REFUSED;
  if (!has("reload")) return fail();
  if (has("hold")) await new Promise<void>((resolve) => Object.assign(window, { finishDiscard: resolve }));
  current = { source: "# Published", draftAt: null };
  return { ok: true };
};
// /editor?draft&summary: the draft changes once while the owner reads its summary. With &slow, publishing takes a second and fails.
let summaries = 0;
// SHA-256 of "# Page", the text on the page: the editor sends the hash of what the owner sees.
const ON_PAGE = "998ddb14e7c8deb05bb22847b8b3f175680bf4072f1caa41d69772189441c608";
export const summarizeSitePageDraftAction = async (_site: string, _page: string, _author?: string, seen?: string) => {
  if (!has("summary")) return fail();
  summaries++;
  return { ok: true, summary: { title: "Page", file: "pages/p.mdx", repo: null, lines: { added: summaries, removed: 0 }, calculators: [], check: { errors: [], warnings: [] }, sourceHash: `draft-${summaries}`, publishedHash: "h", ...(seen === ON_PAGE ? {} : { source: "Another text" }) } };
};
export const publishSitePageDraftLocally = async (_site: string, _page: string, _author?: string, sourceHash?: string) => {
  if (!has("summary")) return fail();
  if (has("slow")) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return { ok: false, error: "The repository refused the commit." };
  }
  if (sourceHash !== "draft-2") return { ok: false, error: "The draft was saved again.", changed: true };
  current = { ...current, draftAt: null };
  return { ok: true, message: "Published." };
};
