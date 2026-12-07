import { bunnyEmbedUrl, type BunnyEmbed } from "@/lib/bunny-stream";
import { bunnyLibraryOwner } from "@/lib/sources";

/**
 * A Bunny embed for a lesson of `customer`'s offering: signed only when that customer lists the
 * library under `bunnyLibraries` (config/sources.yaml). Used by the lesson's VideoPlayer and by the
 * link renewal (lib/video-link-actions.ts), so both sign under the same rule. Ids must be validated
 * first (bunnyEmbedUrl throws otherwise).
 */
export function customerBunnyEmbed(libraryId: string, videoId: string, customer: string | null): BunnyEmbed & { inScope: boolean } {
  const inScope = customer !== null && bunnyLibraryOwner(libraryId) === customer;
  return { ...bunnyEmbedUrl(libraryId, videoId, { sign: inScope }), inScope };
}
