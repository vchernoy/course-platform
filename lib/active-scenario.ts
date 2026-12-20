import { parseSnapshot, serializeSnapshot, type InputMap } from "./active-inputs";

const LIMIT = 2048;
const HASH = /^[0-9a-f]{32}$/;
export const SCENARIO_ID = /^[a-z][a-z0-9-]{0,63}$/;
export type Target = { scenario: string; article: string };
export type Scenario = { revision: string; values: InputMap; target?: Target };
export type SharePage = { path: string; language: "en" | "ru"; article: string };

function fragment(path: string, revision: string, values: InputMap, target?: Target) {
  const payload: unknown[] = [path, revision, [...values]];
  if (target) payload.push(target.scenario, target.article);
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return (target ? "#state=2." : "#state=1.") + btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Full accepted inputs for one rendered calculator. Never use the current search string or fragment. */
export function scenarioLink(origin: string, path: string, revision: string, values: InputMap, target?: Target): string | null {
  if (!HASH.test(revision) || !path.startsWith("/") || path.length > LIMIT || /[?#]/.test(path) ||
      (target && (!SCENARIO_ID.test(target.scenario) || !HASH.test(target.article))) ||
      !serializeSnapshot(values)) return null;
  const link = origin + path + fragment(path, revision, values, target);
  return link.length <= LIMIT ? link : null;
}

/** Bound the wire size before decoding. Also reject noncanonical encodings and duplicate JSON keys. */
export function readScenario(path: string, hash: string): Scenario | null {
  if (hash.length > LIMIT || path.length > LIMIT) return null;
  const prefix = /^#state=([12])\./.exec(hash);
  if (!prefix) return null;
  const stable = prefix[1] === "2";
  try {
    const raw = atob(hash.slice(prefix[0].length).replaceAll("-", "+").replaceAll("_", "/"));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
    const payload = JSON.parse(json);
    if (!Array.isArray(payload) || payload.length !== (stable ? 5 : 3) || payload[0] !== path ||
        typeof payload[1] !== "string" || !HASH.test(payload[1])) return null;
    if (stable && (typeof payload[3] !== "string" || !SCENARIO_ID.test(payload[3]) ||
        typeof payload[4] !== "string" || !HASH.test(payload[4]))) return null;
    const target = stable ? { scenario: payload[3], article: payload[4] } : undefined;
    const values = parseSnapshot(JSON.stringify({ version: 3, values: payload[2] }));
    if (!values || fragment(path, payload[1], values, target) !== hash) return null;
    return target ? { revision: payload[1], values, target } : { revision: payload[1], values };
  } catch {
    return null;
  }
}
