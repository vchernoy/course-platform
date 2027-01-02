/** Log sanitizers without dependencies. Keep this below alerts/email-budget so both can use it. */
import { yamlErrorText } from "@/lib/yaml-error-text";

/** A word, with the rest of the address if it is one. Any word matches, so each is read once, however long it is. */
const WORD_OR_EMAIL = /[\p{L}\p{M}\p{N}._%+-]+(@[\p{L}\p{M}\p{N}.-]+\.[\p{L}\p{M}]{2,})?/gu;

/** Letters of every alphabet count: `иван@example.com` is an address too. */
export function maskEmails(s: string): string {
  return s.replace(WORD_OR_EMAIL, (word, host?: string) => (host ? "[email]" : word));
}

const COMMAND = /,?\s*command\s+was\s*:/i;
const PARSE_RESPONSE = /unable\s+to\s+parse\s+response\s+body\s*:/i;
const PIPELINE = /\bcommand\s+failed\s*:/i;

/** Only known, fixed Redis reasons are safe to retain verbatim. The remote error prefix itself can
 * echo values, even before the SDK's appended command, and pipeline errors have no command suffix.
 */
function redisReason(message: string): string {
  const reason = message.split(COMMAND)[0]!.replace(/^command\s+failed\s*:\s*/i, "").trim();
  for (const fixed of [
    "ERR max requests limit exceeded",
    "ERR busy",
    "ERR timeout",
    "WRONGTYPE Operation against a key holding the wrong kind of value",
  ]) {
    if (reason.toLowerCase() === fixed.toLowerCase()) return fixed;
  }
  return "Redis command failed";
}

/** One bounded line for a failed operation; never log an Error object, its cause or stack.
 * Upstash includes serialized commands and raw malformed replies in error text. Recognize those
 * forms (including wrapped/name-less errors), and never trust arbitrary Upstash response text.
 * An error in a YAML file keeps what is wrong and where, and nothing of the file.
 * Other Error messages retain their short, email-masked diagnostic text.
 */
export function logErrorText(e: unknown): string {
  try {
    if (!(e instanceof Error)) return "failed";
    const name = typeof e.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(e.name) ? e.name : "Error";
    const raw = typeof e.message === "string" ? e.message : "";
    // First: a line of the file in a YAML error may look like one of the others.
    const message =
      yamlErrorText(e) ??
      (name === "UpstashJSONParseError" || PARSE_RESPONSE.test(raw)
        ? "Unable to parse response body"
        : name === "UrlError"
          ? "Invalid Redis URL"
          : name === "UpstashError" || COMMAND.test(raw) || PIPELINE.test(raw)
            ? redisReason(raw)
            : raw);
    return maskEmails(`${name}: ${message}`).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").slice(0, 200);
  } catch {
    return "failed";
  }
}
