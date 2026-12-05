/** `via` on links the page makes itself (lib/code-link-visit.ts): not a code-link open. */
export const CODE_VIA_SIGNIN = "signin";
export const CODE_VIA_APPLY = "apply";

/** True for a visit that counts as opening a code link: no `via`, or one we don't make ourselves. */
export function isCodeLinkOpen(via: string | null | undefined): boolean {
  return via !== CODE_VIA_SIGNIN && via !== CODE_VIA_APPLY;
}
