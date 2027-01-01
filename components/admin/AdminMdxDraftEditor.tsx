"use client";

import { useState } from "react";
import { DraftStatusSection } from "@/components/admin/draft-editor/DraftStatusSection";
import { EditorNotice } from "@/components/admin/draft-editor/EditorNotice";
import { EditorToolbar } from "@/components/admin/draft-editor/EditorToolbar";
import { RenderedPreview } from "@/components/admin/draft-editor/RenderedPreview";
import { SourceSection } from "@/components/admin/draft-editor/SourceSection";
import { useDraftRequests } from "@/components/admin/draft-editor/useDraftRequests";
import { useDraftText } from "@/components/admin/draft-editor/useDraftText";
import { PublishDialog } from "@/components/admin/PublishDialog";
import { draftPageClient, type DraftPage, type MdxPreviewResult } from "@/lib/draft-page-client";
import type { DraftStatus } from "@/lib/drafts/draft-status";
import { publishBlockedReason } from "@/lib/drafts/draft-status-text";
import { draftVersion, serverText } from "@/lib/drafts/editor-text";
import { sourceHashInBrowser } from "@/lib/drafts/source-hash-client";

export type AdminMdxPreviewResult = MdxPreviewResult;

type CommonProps = {
  initialSource: string;
  initialPreview: AdminMdxPreviewResult;
  draftStatus: DraftStatus;
  /** When set, Publish locally is unavailable (must match server action message). */
  localPublishDisabledReason?: string | null;
  /** "git": Publish commits to the course repository (lib/drafts/git-publish.ts). */
  publishMode?: "git" | "local";
  previewLabel?: string;
  sourceHeading?: string;
  helpText: string;
};

export type AdminMdxDraftEditorProps =
  | (Extract<DraftPage, { variant: "lesson" }> & CommonProps)
  | (Extract<DraftPage, { variant: "site" }> & CommonProps & { pythonPreviewAllowed?: boolean });

/**
 * After a save, a publish and a discard the page refreshes and sends another version of the draft.
 * The editor stays in place (its `key` is the page, never the version), so the cursor stays too, and
 * it takes over the server's text only when it holds nothing newer.
 */
export function AdminMdxDraftEditor(props: AdminMdxDraftEditorProps) {
  const { draftStatus, localPublishDisabledReason = null, publishMode = "local", previewLabel = "Preview", sourceHeading = "MDX source" } = props;
  const pythonAllowed = props.variant === "site" && props.pythonPreviewAllowed === true;

  const client = draftPageClient(props);
  const version = draftVersion(draftStatus);
  const draft = useDraftText(serverText(props.initialSource, draftStatus), version);
  const requests = useDraftRequests(client, draft, props.initialPreview, version);
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="space-y-8">
      {confirming ? (
        <PublishDialog
          title="Publish this draft?"
          mode={publishMode}
          note={!draft.unsaved ? null : "The editor has changes that aren’t saved in the draft. They won’t be published: they stay in the editor, still unsaved. To publish them too, cancel and save the draft first."}
          summarize={() => sourceHashInBrowser(draft.builtOn.source).then((seen) => client.summarize(seen))}
          publish={(shown) => client.publish(shown)}
          onPublished={requests.published}
          onClose={() => setConfirming(false)}
        />
      ) : null}
      <DraftStatusSection status={draftStatus} />
      {requests.notice ? <EditorNotice notice={requests.notice} unsaved={draft.unsaved} /> : null}
      {draft.unsaved ? (
        <p className="text-sm text-amber-800">Unsaved changes. Save the draft before using your browser’s Back or Forward buttons.</p>
      ) : null}
      <SourceSection
        variant={props.variant}
        heading={sourceHeading}
        helpText={props.helpText}
        text={draft.text}
        onEdit={draft.edit}
        previewBlock={client.previewBlock}
      >
        <EditorToolbar
          pending={requests.pending}
          publishBlocked={publishBlockedReason(draftStatus, localPublishDisabledReason)}
          publishMode={publishMode}
          previewLabel={previewLabel}
          pythonAllowed={pythonAllowed}
          onDiscard={requests.discard}
          onPublish={() => {
            requests.clearNotice();
            setConfirming(true);
          }}
          onSave={requests.save}
          onPreview={requests.runPreview}
        />
      </SourceSection>
      <RenderedPreview preview={requests.preview} pythonAllowed={pythonAllowed} />
    </div>
  );
}
