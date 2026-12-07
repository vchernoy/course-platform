import { buildOfferingAssetHref } from "@/lib/offering-assets";

type Props = {
  courseSlug: string;
  src: string;
  alt: string;
  className?: string;
};

export function CourseImage({ courseSlug, src, alt, className }: Props) {
  const href = buildOfferingAssetHref(courseSlug, src);
  if (!href) return null;

  return (
    // eslint-disable-next-line @next/next/no-img-element -- lesson assets are served via course API route
    <img
      src={href}
      alt={alt}
      className={
        className ??
        "my-6 h-auto max-w-full rounded-lg border border-zinc-200 shadow-sm"
      }
      loading="lazy"
      decoding="async"
    />
  );
}
