import { MAX_SNAPSHOT_BYTES, parseSnapshot, readerKeyPart, sameInputs, serializeSnapshot, type InputMap } from "./active-inputs";

/** An entirely separate namespace. Never migrate from an ordinary or legacy snapshot. */
export function optInKey(pathname: string, scenario: string, scope?: string): string {
  return "active-inputs-opt-in:v1:" + readerKeyPart(scope) + pathname.split(/[?#]/)[0] + ":scenario:" + scenario;
}

/** An explicit revocation intent survives a tab closing while the lock is held. */
export function optInRevokedKey(key: string, grant: string): string {
  return key + ":revoked:" + grant;
}

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Consent = { grant: string; values: InputMap | null };

/** Consent and snapshot live in the same, bounded record. No record means no consent. */
export function parseOptIn(raw: string | null): Consent | null {
  // JSON escaping a serialized snapshot can at most double its UTF-16 length.
  if (!raw || raw.length > MAX_SNAPSHOT_BYTES * 2 + 128) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || typeof parsed.grant !== "string" || !TOKEN.test(parsed.grant)) return null;
    const snapshot = parsed.snapshot;
    if (snapshot === null) return { grant: parsed.grant, values: null };
    if (typeof snapshot !== "string") return null;
    const values = parseSnapshot(snapshot);
    return values ? { grant: parsed.grant, values } : null;
  } catch { return null; }
}

/**
 * Read one consistent consent generation. A cooperating tab may delete the
 * record and then its marker between the first two reads; absence of the
 * marker alone is insufficient. Revalidate the generation after the marker
 * lookup. Use the initially read snapshot, not a newer value a writer may
 * have stored concurrently after the marker check.
 */
export function readOptInConsent(s: Pick<Storage, "getItem">, key: string): (Consent & { revoked: boolean }) | null {
  try {
    const entry = parseOptIn(s.getItem(key));
    if (!entry) return null;
    const revoked = s.getItem(optInRevokedKey(key, entry.grant)) !== null;
    const current = parseOptIn(s.getItem(key));
    return current?.grant === entry.grant ? { ...entry, revoked } : null;
  } catch { return null; }
}

/** Full snapshots only: on restore the entire current input model must accept them. */
export function serializeOptIn(grant: string, values: InputMap, defaults: InputMap): string | null {
  if (!TOKEN.test(grant)) return null;
  const atDefaults = sameInputs(values, defaults);
  const snapshot = atDefaults ? null : serializeSnapshot(values);
  if (snapshot === null && !atDefaults) return null;
  return JSON.stringify({ version: 1, grant, snapshot });
}
