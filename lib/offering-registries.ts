/**
 * A course's videos.yaml and resources.yaml for the admin. A mistake in one of them takes every lesson
 * offline, but not the admin: its pages go on without that file's entries and say what is wrong in it.
 */
import { contentErrorText } from "@/lib/content-file-problem";
import { loadOfferingResources, type OfferingResourceMap } from "@/lib/offering-resources";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";

export type OfferingRegistries = {
  /** null: the file has a mistake. */
  videos: OfferingVideoMap | null;
  resources: OfferingResourceMap | null;
  /** What is wrong, one line for each file with a mistake. */
  problems: string[];
};

export function loadOfferingRegistries(offeringSlug: string): OfferingRegistries {
  const problems: string[] = [];
  const read = <T,>(file: string, load: (slug: string) => T): T | null => {
    try {
      return load(offeringSlug);
    } catch (e) {
      const why = contentErrorText(e);
      // An error in the YAML itself doesn't name the file.
      problems.push(why.startsWith(`${file}: `) ? why : `${file}: ${why}`);
      return null;
    }
  };
  return { videos: read("videos.yaml", loadOfferingVideos), resources: read("resources.yaml", loadOfferingResources), problems };
}
