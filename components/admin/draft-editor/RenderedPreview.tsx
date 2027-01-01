import { ActiveDocumentClient } from "@/components/mdx/ActiveDocumentClient";
import type { MdxPreviewResult } from "@/lib/draft-page-client";
import { PYTHON_ASSET_PATH } from "@/lib/site-python-assets";

/** The text as the page would show it, or why it can't be shown. `pythonAllowed`: the page may show Python code in colors. */
export function RenderedPreview({ preview, pythonAllowed }: { preview: MdxPreviewResult; pythonAllowed: boolean }) {
  const highlightPython = pythonAllowed && preview.ok && preview.highlightPython === true;
  return (
    <section aria-labelledby="preview-heading">
      <h2 id="preview-heading" className="text-lg font-semibold text-zinc-900">
        Rendered preview
      </h2>
      {!preview.ok ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          {preview.error}
        </div>
      ) : (
        <>
          <ActiveDocumentClient
            className="mt-4 rounded-xl border border-zinc-200 bg-white px-4 py-6 shadow-sm"
            html={preview.html}
            highlightPython={highlightPython}
          />
          {highlightPython ? (
            <a href={`${PYTHON_ASSET_PATH}/notices.txt`} className="mt-2 inline-block text-xs text-zinc-600 underline">Python syntax highlighting notices</a>
          ) : null}
        </>
      )}
    </section>
  );
}
