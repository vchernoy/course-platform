import { startTransition, use, useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdminMdxDraftEditor } from "../../components/admin/AdminMdxDraftEditor";
import { onServer, onRefresh, type OnServer } from "./editor-failure-stubs";

/** Like the edit pages: the same editor gets what the server has after each refresh. */
function Page() {
  const [answer, setAnswer] = useState<OnServer | Promise<OnServer>>(onServer);
  useLayoutEffect(() => {
    // A real pre-effect focus, like clicking a server-rendered textarea before hydration.
    // All layout effects finish before InsertStarter's passive effect installs its listener.
    if (new URLSearchParams(location.search).has("prefocus-starter")) {
      const editor = document.querySelector<HTMLTextAreaElement>('textarea[name="mdx"]')!;
      editor.focus();
      editor.setSelectionRange(1, 2);
    }
  }, []);
  useEffect(() => {
    onRefresh((next) => startTransition(() => setAnswer(next)));
    // Child passive effects have already run. The regression must not focus the
    // textarea again from Playwright, or it would hide the missed-focus bug.
    document.documentElement.dataset.editorEffectsReady = "true";
  }, []);
  const { source, draftAt } = answer instanceof Promise ? use(answer) : answer;
  const draftStatus = draftAt
    ? { hasDraft: true, isStale: false, baseHash: "h", currentHash: "h", updatedAt: draftAt, updatedBy: "owner@example.com" }
    : { hasDraft: false, isStale: false, baseHash: null, currentHash: "h", updatedAt: null, updatedBy: null };
  return (
    <AdminMdxDraftEditor variant="site" siteSlug="s" pageSlug="p" initialSource={source} initialPreview={{ ok: true, html: "<p>Old preview</p>" }} draftStatus={draftStatus} helpText="" publishMode="git" />
  );
}
createRoot(document.querySelector("#root")!).render(<Page />);
