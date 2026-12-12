export const CHANNEL_LABEL = { slack: "Slack", email: "email" } as const;

/** Labels for `/admin?alert=slack,email` after a test alert. A `+` arrives as a space, so older links still read right. */
export function alertChannelLabels(alert: string): string[] {
  // Known channels only: the page shows nothing a link could make up.
  return alert.split(/[,+ ]+/).flatMap((c) => (Object.hasOwn(CHANNEL_LABEL, c) ? [CHANNEL_LABEL[c as keyof typeof CHANNEL_LABEL]] : []));
}
