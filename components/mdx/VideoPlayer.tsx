import type { CourseVideoMap } from "@/lib/offering-videos";
import { bunnyTokenTtlSeconds, isValidBunnyLibraryId, isValidBunnyVideoId } from "@/lib/bunny-stream";
import { customerBunnyEmbed } from "@/lib/bunny-scope";
import { logDevWarning, logProdDiagnostic } from "@/lib/logger";
import { customerOfOffering } from "@/lib/content-roots";
import { CLOUDFLARE_ID_RE, VIMEO_HASH_RE, VIMEO_ID_RE, YOUTUBE_ID_RE } from "@/lib/offering-videos";
import { isLimitedVideo, recordingClosedMessage } from "@/lib/recordings";
import { RenewingBunnyPlayer } from "@/components/mdx/RenewingBunnyPlayer";

/**
 * Who a video is being rendered for. Set only by server code from the lesson's offering, never from
 * MDX props. Bunny links are signed only when this customer owns the video's library.
 */
type SigningScope = {
  customer: string | null;
  /**
   * The viewer's recordings date (#37). When `open` is false, limited videos show "available until"
   * instead of a player, and no Bunny link is signed.
   */
  recordings?: { until: string | null; open: boolean };
  /**
   * The lesson page being rendered (set by the lesson route only). With it, a signed Bunny video
   * from videos.yaml renews its link before expiry; the renewal re-checks access on the server.
   */
  renew?: { offering: string; lesson: string };
};

/**
 * Direct iframe embed props (Vimeo, Cloudflare Stream or Bunny Stream). Not DRM — see README.
 *
 * This is a server component: Bunny links are signed here, after the lesson route's enrollment
 * check, with a key from server env (lib/bunny-stream.ts). Do not turn it into a client component.
 *
 * For MDX inside a lesson, the page wraps {@link createLessonVideoPlayer} so you can also pass
 * `{ assetId }` and resolve rows from `content/offerings/<slug>/videos.yaml`.
 */
export type VideoPlayerProps = (
  | {
      provider: "youtube";
      videoId: string;
      title?: string;
      poster?: string;
    }
  | {
      provider: "vimeo";
      videoId: string;
      title?: string;
      /** Reserved for native video later; ignored for iframe embeds. */
      poster?: string;
      /** Vimeo private / unlisted embed hash (`h` query param). */
      privacyHash?: string;
    }
  | {
      provider: "cloudflare";
      playbackId: string;
      title?: string;
      poster?: string;
    }
  | {
      provider: "bunny";
      libraryId: string;
      videoId: string;
      title?: string;
      poster?: string;
    }
) & { limited?: boolean };

/** Props MDX may pass: registry id or full direct {@link VideoPlayerProps}. */
export type VideoPlayerMdxProps = { assetId: string } | VideoPlayerProps;

function cloudflareIframeSrc(playbackId: string): string {
  const customer = process.env.NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER?.trim();
  if (customer) {
    return `https://${customer}/${playbackId}/iframe`;
  }
  return `https://iframe.videodelivery.net/${playbackId}`;
}

/**
 * Renders a hosted video iframe from explicit provider props (backward compatible with all existing MDX).
 * Without a lesson scope (see {@link createLessonVideoPlayer}) Bunny embeds are never signed.
 */
export function VideoPlayer(props: VideoPlayerProps) {
  return renderVideo(props, { customer: null });
}

function renderVideo(props: VideoPlayerProps, scope: SigningScope, assetId?: string) {
  let iframeSrc: string | null = null;

  if (scope.recordings && !scope.recordings.open && isLimitedVideo(props)) {
    return (
      <figure className="my-8" data-recording-expired>
        {props.title ? <figcaption className="mb-2 text-sm font-medium text-zinc-800">{props.title}</figcaption> : null}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-6 text-center text-sm text-zinc-600">
          {recordingClosedMessage(scope.recordings.until)}
        </div>
      </figure>
    );
  }

  if (props.provider === "youtube") {
    const id = String(props.videoId ?? "").trim();
    if (!YOUTUBE_ID_RE.test(id)) {
      return (
        <div data-content-error="VideoPlayer" className="my-8 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          YouTube video needs the 11-character <code className="font-mono">videoId</code>.
        </div>
      );
    }
    iframeSrc = `https://www.youtube-nocookie.com/embed/${id}`;
  } else if (props.provider === "vimeo") {
    const id = String(props.videoId ?? "").trim();
    const hash = props.privacyHash === undefined || props.privacyHash === "" ? "" : String(props.privacyHash).trim();
    if (!VIMEO_ID_RE.test(id) || (hash && !VIMEO_HASH_RE.test(hash))) {
      return (
        <div data-content-error="VideoPlayer" className="my-8 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Vimeo video needs the numeric <code className="font-mono">videoId</code> (and, for an unlisted video, the
          letters-and-digits <code className="font-mono">privacyHash</code>).
        </div>
      );
    }
    iframeSrc = `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ""}`;
  } else if (props.provider === "cloudflare") {
    const id = String(props.playbackId ?? "").trim();
    if (!CLOUDFLARE_ID_RE.test(id)) {
      return (
        <figure className="my-8">
          {props.title ? (
            <figcaption className="mb-2 text-sm font-medium text-zinc-800">{props.title}</figcaption>
          ) : null}
          <div data-content-error="VideoPlayer" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Cloudflare Stream needs the 32-character <code className="font-mono">playbackId</code>. Set it in
            MDX (<code className="font-mono">VideoPlayer</code> direct mode) or under{" "}
            <code className="font-mono">videos.yaml</code> for that asset id.
          </div>
        </figure>
      );
    }
    iframeSrc = cloudflareIframeSrc(id);
  } else if (props.provider === "bunny") {
    const libraryId = String(props.libraryId ?? "").trim();
    const videoId = String(props.videoId ?? "").trim().toLowerCase();
    if (!isValidBunnyLibraryId(libraryId) || !isValidBunnyVideoId(videoId)) {
      return (
        <div data-content-error="VideoPlayer" className="my-8 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Bunny video needs a numeric <code className="font-mono">libraryId</code> and the video GUID as{" "}
          <code className="font-mono">videoId</code> (in <code className="font-mono">videos.yaml</code> or the MDX
          props).
        </div>
      );
    }
    const embed = customerBunnyEmbed(libraryId, videoId, scope.customer);
    if (!embed.inScope) {
      // Another customer's (or an unregistered) library: never mint a token for it.
      logDevWarning(
        "VideoPlayer",
        `Bunny library ${libraryId} is not in bunnyLibraries of customer ${scope.customer ?? "(none)"}; embed is unsigned`
      );
      logProdDiagnostic("VideoPlayer", "bunny_library_not_in_scope");
    } else if (!embed.signed) {
      // Plays only while the library has token auth off, i.e. the video is effectively public.
      logDevWarning("VideoPlayer", "BUNNY_STREAM_TOKEN_KEY not set; Bunny embed is unsigned");
      logProdDiagnostic("VideoPlayer", "bunny_unsigned_embed");
    }
    if (embed.signed && embed.expires !== undefined && scope.renew && assetId) {
      // Renews the link in the page before it expires (lib/video-link-renew.ts re-checks access).
      return (
        <figure className="my-8">
          {props.title ? <figcaption className="mb-2 text-sm font-medium text-zinc-800">{props.title}</figcaption> : null}
          <RenewingBunnyPlayer
            src={embed.src}
            expires={embed.expires}
            serverNowMs={Date.now()}
            ttlSeconds={bunnyTokenTtlSeconds()}
            title={props.title ?? "Video"}
            renew={{ ...scope.renew, assetId }}
          />
        </figure>
      );
    }
    iframeSrc = embed.src;
  } else {
    const _exhaustive: never = props;
    return _exhaustive;
  }

  const title = props.title ?? "Video";

  return (
    <figure className="my-8">
      {props.title ? (
        <figcaption className="mb-2 text-sm font-medium text-zinc-800">
          {props.title}
        </figcaption>
      ) : null}
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-sm">
        <iframe
          src={iframeSrc}
          title={title}
          className="absolute inset-0 h-full w-full border-0"
          allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
          allowFullScreen
          loading="lazy"
          // Bunny's allowed-domain check reads the Referer; send our origin to the player host.
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    </figure>
  );
}

/**
 * Use as the MDX `VideoPlayer` component once per lesson render (closes over `videos.yaml` rows).
 * `offeringSlug` sets the signing scope: Bunny videos are signed only for libraries that the
 * offering's customer lists under `bunnyLibraries` in config/sources.yaml.
 */
export function createLessonVideoPlayer(videos: CourseVideoMap, offeringSlug?: string, recordings?: SigningScope["recordings"], lessonSlug?: string) {
  const scope: SigningScope = {
    customer: offeringSlug ? customerOfOffering(offeringSlug) : null,
    ...(recordings ? { recordings } : {}),
    ...(offeringSlug && lessonSlug ? { renew: { offering: offeringSlug, lesson: lessonSlug } } : {}),
  };
  return function VideoPlayerMdx(props: VideoPlayerMdxProps) {
    const maybeAssetId = (props as { assetId?: unknown }).assetId;
    const assetId = typeof maybeAssetId === "string" ? maybeAssetId.trim() : "";

    if (assetId !== "") {
      const row = videos[assetId];
      if (!row) {
        return (
          <div data-content-error="VideoPlayer" className="my-8 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Unknown video <code className="font-mono">{assetId}</code>. Add{" "}
            <code className="font-mono">videos.{assetId}</code> in{" "}
            <code className="font-mono">content/offerings/&lt;slug&gt;/videos.yaml</code>.
          </div>
        );
      }
      return renderVideo(row, scope, assetId);
    }

    return renderVideo(props as VideoPlayerProps, scope);
  };
}
