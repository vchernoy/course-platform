import { useRef, type ReactNode } from "react";
import { InsertStarter } from "@/components/admin/InsertStarter";
import { LiveActivePreview } from "@/components/admin/LiveActivePreview";
import type { DraftPageClient } from "@/lib/draft-page-client";

type Props = {
  variant: "lesson" | "site";
  heading: string;
  helpText: string;
  text: string;
  onEdit: (text: string) => void;
  previewBlock: DraftPageClient["previewBlock"];
  /** The buttons next to the heading. */
  children: ReactNode;
};

/** The text being edited, with what follows the cursor in it: the starters and the calculator at the cursor. */
export function SourceSection({ variant, heading, helpText, text, onEdit, previewBlock, children }: Props) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  return (
    <section aria-labelledby="mdx-source-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="mdx-source-heading" className="text-lg font-semibold text-zinc-900">
          {heading}
        </h2>
        {children}
      </div>
      <InsertStarter variant={variant} editorRef={editorRef} onInserted={onEdit} />
      <textarea
        ref={editorRef}
        name="mdx"
        value={text}
        onChange={(e) => onEdit(e.target.value)}
        spellCheck={false}
        className="mt-3 min-h-[220px] w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 font-mono text-xs leading-relaxed text-zinc-900 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30"
        aria-label="MDX source editor"
      />
      <LiveActivePreview editorRef={editorRef} source={text} renderOnServer={previewBlock} />
      <p className="mt-2 text-xs text-zinc-500">{helpText}</p>
    </section>
  );
}
