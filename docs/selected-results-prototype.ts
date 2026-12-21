// Offline design experiment. Never imported by the application or the link codec.
import { createHash } from "node:crypto";
import { readScenario, scenarioLink } from "../lib/active-scenario";
import { sameInputs, type InputMap } from "../lib/active-inputs";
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

// Node-only wire experiment. The trusted host selects outputs, format, identity and
// approved session. The sender never controls which recipient expressions run.
type Identity = { origin: string; path: string; scenario: string; revision: string; article: string };

export function candidateLink(session: Session, { origin, path, scenario, revision, article }: Identity,
  outputs: readonly Output[]): string | null {
  const stamp = fingerprint(session, outputs);
  if (!stamp) return null;
  const base = scenarioLink(origin, path, revision, session.allInputValues(), { scenario, article });
  if (!base) return null;
  const link = base.replace("#state=2.", "#state=3.") + "." + stamp.schema + "." + stamp.results;
  return link.length <= 2048 ? link : null;
}

const canonical = (part: string) => Buffer.from(part, "base64url").toString("base64url") === part;

/** The host supplies a new isolated session after checking unique ID and all controls.
 * An incompatible snapshot must never be promoted to the recipient's live inputs. */
export function receiveCandidate(hash: string, { origin, path, scenario, revision, article }: Identity,
  outputs: readonly Output[], isolated: (values: InputMap) => Session | null) {
  if (origin.length + path.length + hash.length > 2048) return "invalid";
  const parts = /^#state=3\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(hash);
  if (!parts || !canonical(parts[2]) || !canonical(parts[3])) return "invalid";
  const sent = readScenario(path, "#state=2." + parts[1]);
  if (!sent?.target || sent.target.scenario !== scenario) return "invalid";
  const session = isolated(sent.values);
  if (!session || !sameInputs(session.allInputValues(), sent.values)) return "invalid";
  return compare(true, { model: sent.revision, article: sent.target.article, schema: parts[2], results: parts[3] },
    { model: revision, article }, fingerprint(session, outputs));
}
