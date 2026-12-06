// Server actions that throw, as a crashed or timed-out request does in the browser.
const fail = async (): Promise<never> => { throw new Error("An unexpected response was received from the server."); };
export const previewSiteMdxAction = fail, previewLessonMdxAction = fail;
export const saveSitePageDraftAction = fail, discardSitePageDraftAction = fail, publishSitePageDraftLocally = fail;
export const saveLessonDraftAction = fail, discardLessonDraftAction = fail, publishLessonDraftLocally = fail;
export const useRouter = () => ({ refresh() {} });
