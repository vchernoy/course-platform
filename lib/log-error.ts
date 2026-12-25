import { maskEmails } from "@/lib/alerts";

/**
 * What a failure may say in a server log line or an alert: the error's name and its message without
 * personal data. Upstash's errors repeat the command that failed, and with it a student's email or
 * saved state, or the answer that couldn't be parsed, so that part is cut off. Anything that still
 * looks like an email is masked.
 */
export function logErrorText(e: unknown): string {
  if (!(e instanceof Error)) return "failed";
  const message = e.message.split(/,? *command was:|(?<=unable to parse response body):/i)[0]!;
  return maskEmails(`${e.name}: ${message}`).slice(0, 200);
}
