import fs from "fs";
import path from "path";
import { isValidBunnyLibraryId, isValidBunnyVideoId } from "@/lib/bunny-stream";
import { offeringDir, readContentFile } from "@/lib/content-roots";
import { parseYaml } from "@/lib/parse-yaml";
import { assertSafeSlug, isSafeSlug } from "@/lib/slug";
import { invalidAssetId } from "@/lib/yaml-keys";


/** Row shape matches {@link VideoPlayer} direct props (keep in sync manually). */
/** `limited`: plays only until the student's recordings date (#37). Default: Bunny yes, others no. */
export type OfferingVideoEntry = (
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
      poster?: string;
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
      /** Bunny Stream library id (numeric). */
      libraryId: string;
      /** Bunny video GUID. */
      videoId: string;
      title?: string;
      poster?: string;
    }
) & { limited?: boolean };

/** @deprecated use OfferingVideoMap — alias for existing imports */
export type CourseVideoEntry = OfferingVideoEntry;
export type OfferingVideoMap = Record<string, OfferingVideoEntry>;
export type CourseVideoMap = OfferingVideoMap;

function prefix(msg: string) {
  return `videos.yaml: ${msg}`;
}

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
/** A Vimeo video id: digits only. */
export const VIMEO_ID_RE = /^\d{1,15}$/;
/** A Vimeo unlisted-video hash (the `h` query parameter). */
export const VIMEO_HASH_RE = /^[A-Za-z0-9]{1,64}$/;
/** A Cloudflare Stream video id: 32 hex digits. */
export const CLOUDFLARE_ID_RE = /^[0-9a-f]{32}$/i;

function parseOneEntry(assetId: string, raw: unknown): OfferingVideoEntry {
  const row = parseProviderEntry(assetId, raw);
  const limited = (raw as Record<string, unknown>).limited;
  if (limited !== undefined) {
    if (typeof limited !== "boolean") throw new Error(prefix(`videos["${assetId}"].limited must be true or false`));
    row.limited = limited;
  }
  return row;
}

function parseProviderEntry(assetId: string, raw: unknown): OfferingVideoEntry {
  if (raw === null || typeof raw !== "object") {
    throw new Error(prefix(`videos["${assetId}"] must be an object`));
  }
  const o = raw as Record<string, unknown>;
  const provider = o.provider;

  if (provider === "youtube") {
    const videoId = typeof o.videoId === "string" ? o.videoId.trim() : "";
    if (!YOUTUBE_ID_RE.test(videoId)) {
      throw new Error(prefix(`videos["${assetId}"].videoId must be the 11-character YouTube video id`));
    }
    const row: OfferingVideoEntry = { provider: "youtube", videoId };
    if (typeof o.title === "string" && o.title.trim()) row.title = o.title.trim();
    if (typeof o.poster === "string" && o.poster.trim()) row.poster = o.poster.trim();
    return row;
  }

  if (provider === "vimeo") {
    if (typeof o.videoId !== "string" || !o.videoId.trim()) {
      throw new Error(prefix(`videos["${assetId}"].videoId must be a non-empty string`));
    }
    const row: OfferingVideoEntry = {
      provider: "vimeo",
      videoId: o.videoId.trim(),
    };
    if (typeof o.title === "string" && o.title.trim()) row.title = o.title.trim();
    if (typeof o.poster === "string" && o.poster.trim()) row.poster = o.poster.trim();
    if (typeof o.privacyHash === "string" && o.privacyHash.trim()) {
      row.privacyHash = o.privacyHash.trim();
    }
    return row;
  }

  if (provider === "cloudflare") {
    if (typeof o.playbackId !== "string") {
      throw new Error(prefix(`videos["${assetId}"].playbackId must be a string`));
    }
    const row: OfferingVideoEntry = {
      provider: "cloudflare",
      playbackId: o.playbackId,
    };
    if (typeof o.title === "string" && o.title.trim()) row.title = o.title.trim();
    if (typeof o.poster === "string" && o.poster.trim()) row.poster = o.poster.trim();
    return row;
  }

  if (provider === "bunny") {
    // YAML may give an unquoted library id as a number.
    const libraryId =
      typeof o.libraryId === "number" && Number.isInteger(o.libraryId)
        ? String(o.libraryId)
        : typeof o.libraryId === "string"
          ? o.libraryId.trim()
          : "";
    if (!isValidBunnyLibraryId(libraryId)) {
      throw new Error(prefix(`videos["${assetId}"].libraryId must be the numeric Bunny library id`));
    }
    const videoId = typeof o.videoId === "string" ? o.videoId.trim() : "";
    if (!isValidBunnyVideoId(videoId)) {
      throw new Error(prefix(`videos["${assetId}"].videoId must be the Bunny video GUID`));
    }
    const row: OfferingVideoEntry = { provider: "bunny", libraryId, videoId: videoId.toLowerCase() };
    if (typeof o.title === "string" && o.title.trim()) row.title = o.title.trim();
    if (typeof o.poster === "string" && o.poster.trim()) row.poster = o.poster.trim();
    return row;
  }

  throw new Error(
    prefix(`videos["${assetId}"].provider must be "youtube", "vimeo", "cloudflare" or "bunny"`)
  );
}

export function validateVideosContent(raw: unknown): OfferingVideoMap {
  if (raw === null || typeof raw !== "object") {
    throw new Error(prefix("root must be a mapping (object)"));
  }

  const root = raw as Record<string, unknown>;
  if (!("videos" in root)) {
    throw new Error(prefix('"videos" is required'));
  }
  const videosRaw = root.videos;
  if (videosRaw === null || typeof videosRaw !== "object" || Array.isArray(videosRaw)) {
    throw new Error(prefix('"videos" must be a mapping (object)'));
  }

  const videosObj = videosRaw as Record<string, unknown>;
  const out: OfferingVideoMap = {};

  for (const [i, assetId] of Object.keys(videosObj).entries()) {
    if (!isSafeSlug(assetId)) {
      throw new Error(prefix(invalidAssetId("videos", i)));
    }
    out[assetId] = parseOneEntry(assetId, videosObj[assetId]);
  }

  return out;
}

export function loadOfferingVideos(offeringSlug: string): OfferingVideoMap {
  assertSafeSlug("offeringSlug", offeringSlug);
  const dir = offeringDir(offeringSlug);
  if (!dir) return {};
  const filePath = path.join(/*turbopackIgnore: true*/ dir, "videos.yaml");
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = parseYaml(readContentFile(filePath));
  return validateVideosContent(raw);
}
