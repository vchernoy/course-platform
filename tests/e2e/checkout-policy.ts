/** Preserve an optional local run while failing an explicitly requested sandbox rehearsal. */
export function checkoutBlocker(required: boolean, missing: string[]): string | undefined {
  if (!missing.length) return;
  const reason = `Missing checkout settings (${missing.join(", ")}). No payment or refund verified.`;
  if (required) throw new Error(reason);
  return reason;
}

/** Reject non-preview URL shapes before making a bypass request or signing in.
 * The operator must still verify deployment ownership and review the preview code.
 */
export function validatePreview(base: string | undefined) {
  if (!base || !/^https:\/\/[a-z0-9-]+\.vercel\.app\/?$/.test(base)) {
    throw new Error("Use the HTTPS origin of a reviewed Vercel preview.");
  }
}
