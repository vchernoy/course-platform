import { startTransition, use, useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdminMdxDraftEditor } from "../../components/admin/AdminMdxDraftEditor";
import { onServer, onRefresh, type OnServer } from "./editor-failure-stubs";

/** Like the edit pages: the same editor gets what the server has after each refresh. */
function Page() {
  const [left, setLeft] = useState(false);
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
  if (left) return <h1>Admin sites</h1>;
  return (
    <>
      {new URLSearchParams(location.search).has("navigation") ? (
        // Model the admin layout's Next Link: a React click handler changes the URL and
        // unmounts this route without a document unload. The warning must run before it.
        <nav><a href="/admin-fixture/sites" onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          history.pushState(null, "", event.currentTarget.href);
          setLeft(true);
        }}><span>Sites</span></a><a href="#mdx-source-heading">Source section</a></nav>
      ) : null}
      <AdminMdxDraftEditor variant="site" siteSlug="s" pageSlug="p" initialSource={source} initialPreview={{ ok: true, html: "<p>Old preview</p>" }} draftStatus={draftStatus} helpText="" publishMode="git" />
    </>
  );
}
createRoot(document.querySelector("#root")!).render(<Page />);
