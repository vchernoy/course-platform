import { RecordingUploads } from "@/components/admin/RecordingUploads";
import { canAdminPublishOffering } from "@/lib/admin-auth";
import type { OfferingVideoMap } from "@/lib/offering-videos";
import type { OfferingMeta } from "@/lib/offerings";
import { recordingSlots, recordingUploadSetup } from "@/lib/recording-upload";

/**
 * "Lesson recordings" on a course's admin page (#20), for owners and only for a course whose modules
 * name recording slots. Only the slots that are still empty get an upload; what isn't set up in this
 * deployment is said in one line instead.
 */
export function RecordingUploadSection({ email, offeringSlug, offering, videos }: { email: string | undefined; offeringSlug: string; offering: OfferingMeta; videos: OfferingVideoMap }) {
  if (!canAdminPublishOffering(email, offeringSlug)) return null;
  const slots = recordingSlots(offering);
  if (!slots.length) return null;
  // Only the reason goes to the page, never the setup itself (it holds the library's API key).
  const ready = recordingUploadSetup(offeringSlug);
  return (
    <section className="mt-10" data-recording-uploads>
      <h2 className="text-lg font-semibold text-zinc-900">Lesson recordings</h2>
      {ready.setup ? (
        <RecordingUploads offering={offeringSlug} emptySlots={slots.filter((s) => !Object.hasOwn(videos, s.slot))} />
      ) : (
        <p className="mt-2 text-sm text-zinc-600">Uploading recordings from here isn&apos;t set up: {ready.reason}</p>
      )}
    </section>
  );
}
