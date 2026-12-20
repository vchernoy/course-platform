import { parseSnapshot, serializeSnapshot, type InputMap } from "./active-inputs";

const PREFIX = "#state=1.";
const LIMIT = 2048;
const ID = /^[0-9a-f]{32}$/;
export type Scenario = { revision: string; values: InputMap };
export type SharePage = { path: string; language: "en" | "ru" };

function fragment(path: string, revision: string, values: InputMap) {
  const text = JSON.stringify([path, revision, [...values]]);
  return PREFIX + btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Full accepted inputs for one rendered calculator. Never use the current search string or fragment. */
export function scenarioLink(origin: string, path: string, revision: string, values: InputMap): string | null {
  if (!ID.test(revision) || !path.startsWith("/") || path.length > LIMIT || /[?#]/.test(path) ||
      !serializeSnapshot(values)) return null;
  const link = origin + path + fragment(path, revision, values);
  return link.length <= LIMIT ? link : null;
}

/** Bound the wire size before decoding. Also reject noncanonical encodings and duplicate JSON keys. */
export function readScenario(path: string, hash: string): Scenario | null {
  if (!hash.startsWith(PREFIX) || hash.length > LIMIT || path.length > LIMIT) return null;
  try {
    const raw = atob(hash.slice(PREFIX.length).replaceAll("-", "+").replaceAll("_", "/"));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
    const payload = JSON.parse(json);
    if (!Array.isArray(payload) || payload.length !== 3 || payload[0] !== path ||
        typeof payload[1] !== "string" || !ID.test(payload[1])) return null;
    const values = parseSnapshot(JSON.stringify({ version: 3, values: payload[2] }));
    if (!values || fragment(path, payload[1], values) !== hash) return null;
    return { revision: payload[1], values };
  } catch {
    return null;
  }
}
