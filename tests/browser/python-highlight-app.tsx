import { useState } from "react";
import { SitePythonHighlight } from "../../components/mdx/SitePythonHighlight";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";

export function PythonHighlightApp({ html, nextHtml, mode }: { html: string; nextHtml: string; mode: "reader" | "preview" | "plain" }) {
  const [revision, setRevision] = useState(0);
  const [visible, setVisible] = useState(true);
  const content = revision ? nextHtml : html;
  return <>
    <button onClick={() => setRevision(1)}>Next article</button>
    <button onClick={() => setVisible(false)}>Leave article</button>
    {visible && (mode === "preview" ? <ActiveDocumentClient html={content} highlightPython /> :
      <article className="lesson-mdx" key={revision} data-site-python-host="">
        <div dangerouslySetInnerHTML={{ __html: content }} />
        {mode === "reader" && <SitePythonHighlight revision={String(revision)} />}
      </article>)}
  </>;
}
