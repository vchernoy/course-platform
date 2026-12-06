import { createRoot } from "react-dom/client";
import { AdminMdxDraftEditor } from "../../components/admin/AdminMdxDraftEditor";
const draftStatus = { hasDraft: false, isStale: false, baseHash: null, currentHash: "h", updatedAt: null, updatedBy: null };
createRoot(document.querySelector("#root")!).render(
  <AdminMdxDraftEditor variant="site" siteSlug="s" pageSlug="p" initialSource="# Page" initialPreview={{ ok: true, html: "<p>Old preview</p>" }} draftStatus={draftStatus} helpText="" publishMode="git" />
);
