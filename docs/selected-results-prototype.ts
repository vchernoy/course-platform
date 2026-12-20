// Offline design experiment. Never imported by the application or the link codec.
import { createHash } from "node:crypto";
import { formatNumber, parseFormat, type Session } from "@vchernoy/calc";

type Output = readonly [name: string, format: string];
type Stamp = { schema: string; results: string };
type Versions = { model: string; article: string };

function digest(values: unknown) {
  return createHash("sha256").update(JSON.stringify(values)).digest("base64url");
}

/** Outputs come from a trusted author allowlist of visible, public numeric bindings. */
export function fingerprint(session: Session, outputs: readonly Output[]): Stamp | null {
  if (!outputs.length || outputs.length > 8) return null;
  const ordered = [...outputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const displayed: string[] = [];
  for (const [name, spec] of ordered) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(name) ||
        session.program.names.get(name)?.kind !== "value" ||
        !/^(int|(fixed|percent|pct):[0-6])$/.test(spec)) return null;
    const format = parseFormat(spec);
    const result = session.get(name);
    if (typeof format === "string" || result?.kind !== "value" || !Number.isFinite(result.value)) return null;
    displayed.push(formatNumber(result.value, format, "en-US"));
  }
  if (new Set(ordered.map(([name]) => name)).size !== ordered.length) return null;
  const schema = digest(["display-v1", ordered]);
  return { schema, results: digest([schema, displayed]) };
}

/** Both stamps and revisions are already decoded. Restoration is a separate gate. */
export function compare(
  acceptedInputs: boolean,
  sent: Versions & Stamp,
  current: Versions,
  calculated: Stamp | null,
) {
  if (!acceptedInputs) return "invalid";
  if (!calculated || sent.schema !== calculated.schema) return "unavailable";
  if (sent.results !== calculated.results) return "results-changed";
  if (sent.model !== current.model) return "model-changed";
  if (sent.article !== current.article) return "article-changed";
  return "same";
}
