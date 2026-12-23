import { startTransition, use, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdminMdxDraftEditor } from "../../components/admin/AdminMdxDraftEditor";
import { EditorNotice } from "../../components/admin/EditorNotice";
import { onServer, onRefresh, type OnServer } from "./editor-failure-stubs";

/** Like the edit pages: the editor starts afresh when the draft the server sends is another one. */
function Page() {
  const [answer, setAnswer] = useState<OnServer | Promise<OnServer>>(onServer);
  useEffect(() => onRefresh((next) => startTransition(() => setAnswer(next))), []);
  const { source, draftAt } = answer instanceof Promise ? use(answer) : answer;
  const draftStatus = draftAt
    ? { hasDraft: true, isStale: false, baseHash: "h", currentHash: "h", updatedAt: draftAt, updatedBy: "owner@example.com" }
    : { hasDraft: false, isStale: false, baseHash: null, currentHash: "h", updatedAt: null, updatedBy: null };
  return (
    <EditorNotice>
      <AdminMdxDraftEditor key={draftAt ?? "published"} variant="site" siteSlug="s" pageSlug="p" initialSource={source} initialPreview={{ ok: true, html: "<p>Old preview</p>" }} draftStatus={draftStatus} helpText="" publishMode="git" />
    </EditorNotice>
  );
}
createRoot(document.querySelector("#root")!).render(<Page />);
