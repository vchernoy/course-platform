/**
 * The CSS classes content may put on the manual anchors (`<Anchor className>`, `<AnchorBlock className>`).
 * Content never needs one today, so the list is empty; add a class here when a page needs it. Any
 * other class is dropped, so content can't pick up the site's own utility classes.
 */
export const ALLOWED_ANCHOR_CLASSES: readonly string[] = [];

/** `className` reduced to the classes in `allowed` (in their order of appearance), or "". */
export function allowedClassNames(className: unknown, allowed: readonly string[] = ALLOWED_ANCHOR_CLASSES): string {
  if (typeof className !== "string") return "";
  return className
    .split(/\s+/)
    .filter((c) => c && allowed.includes(c))
    .join(" ");
}
