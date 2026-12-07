export const CHANNEL_LABEL = { slack: "Slack", email: "email" } as const;

/** Labels for `/admin?alert=slack,email` after a test alert. A `+` arrives as a space, so older links still read right. */
export function alertChannelLabels(alert: string): string[] {
  return alert.split(/[,+ ]+/).filter(Boolean).map((c) => CHANNEL_LABEL[c as keyof typeof CHANNEL_LABEL] ?? c);
}
