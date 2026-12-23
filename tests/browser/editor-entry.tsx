import { createRoot } from "react-dom/client";
import { AdminMdxDraftEditor } from "../../components/admin/AdminMdxDraftEditor";
// /editor?draft: with a saved draft that can be published (see editor-failure-stubs.ts for ?summary).
const draftStatus = new URLSearchParams(location.search).has("draft")
  ? { hasDraft: true, isStale: false, baseHash: "h", currentHash: "h", updatedAt: "2027-01-01", updatedBy: "owner@example.com" }
  : { hasDraft: false, isStale: false, baseHash: null, currentHash: "h", updatedAt: null, updatedBy: null };
createRoot(document.querySelector("#root")!).render(
  <AdminMdxDraftEditor variant="site" siteSlug="s" pageSlug="p" initialSource="# Page" initialPreview={{ ok: true, html: "<p>Old preview</p>" }} draftStatus={draftStatus} helpText="" publishMode="git" />
);
