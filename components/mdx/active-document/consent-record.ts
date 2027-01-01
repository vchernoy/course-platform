import type { InputMap } from "@/lib/active-inputs";
import { optInRevokedKey, parseOptIn, readOptInConsent } from "@/lib/active-opt-in";
import { browserStorage } from "./browser-storage";

/** What a tab finds in the record: at most one of the two. */
export type StoredConsent = {
  given?: { grant: string; values: InputMap | null };
  /** The grant of a revoked consent whose record is still there. Its values are never handed out: the record can only be removed. */
  revoked?: string;
};

/** What a tab may do with the record while it holds the lock. Each operation can throw: storage can be full or blocked. */
export type LockedRecord = {
  /** Writes the record of a new consent and checks that it is there. */
  create(grant: string, text: string): void;
  /** Whether the record belongs to this consent and nobody has revoked it. */
  holds(grant: string): boolean;
  write(text: string): void;
  isRevoked(grant: string): boolean;
  /** Removes the record of this consent and then its revocation marker. True when the record belongs to another consent: then it stays. */
  remove(grant: string): boolean;
};

/**
 * The stored consent of one sensitive calculator. One storage record holds both consent and values
 * (lib/active-opt-in.ts). Serialize updates under a per-key Web Lock so a stale tab cannot re-create
 * data after consent is revoked.
 */
export function createConsentRecord(key: string) {
  const available = (() => {
    try { return typeof navigator.locks?.request === "function" && typeof crypto.randomUUID === "function"; }
    catch { return false; }
  })();
  const revoked = (s: Storage, grant: string) => s.getItem(optInRevokedKey(key, grant)) !== null;

  const operations = (s: Storage): LockedRecord => ({
    create(grant, text) {
      s.setItem(key, text);
      if (parseOptIn(s.getItem(key))?.grant !== grant) throw new Error("Could not save consent");
    },
    holds: (grant) => parseOptIn(s.getItem(key))?.grant === grant && !revoked(s, grant),
    write: (text) => s.setItem(key, text),
    isRevoked: (grant) => revoked(s, grant),
    // Under the lock no stale writer can still pass its grant check after this
    // cleanup. Remove the tombstone only once the revoked record is gone.
    remove(grant) {
      const raw = s.getItem(key);
      const existing = parseOptIn(raw)?.grant;
      const anotherGrant = !!existing && existing !== grant;
      if (!anotherGrant && raw !== null) {
        s.removeItem(key);
        if (s.getItem(key) !== null) throw new Error("Could not remove saved inputs");
      }
      s.removeItem(optInRevokedKey(key, grant));
      return anotherGrant;
    },
  });

  return {
    /** Whether this browser can coordinate consent across tabs. Without that nothing is read or saved. */
    available,
    load(): StoredConsent {
      const s = browserStorage();
      const entry = available && s ? readOptInConsent(s, key) : null;
      if (!entry) return {};
      return entry.revoked ? { revoked: entry.grant } : { given: entry };
    },
    /** No asynchronous read-modify-write outside this origin's exclusive lock. Rejects when the operation throws or storage is blocked. */
    locked: async (operation: (record: LockedRecord) => void) => navigator.locks.request(key, () => {
      const s = browserStorage();
      if (!s) throw new Error("Storage unavailable");
      operation(operations(s));
    }),
    /**
     * Marks the specific grant as revoked synchronously: this is durable even
     * if the user closes this tab before the asynchronous lock is acquired.
     * Other tabs and future mounts refuse to restore or save that grant.
     * False when the mark can't be confirmed.
     */
    markRevoked(grant: string): boolean {
      try {
        const s = browserStorage();
        if (!s) throw new Error("Storage unavailable");
        s.setItem(optInRevokedKey(key, grant), "1");
        return revoked(s, grant);
      } catch {
        return false;
      }
    },
    /** Whether a storage event can concern this consent. */
    isAbout: (changedKey: string | null, grant: string) =>
      changedKey === key || changedKey === null || changedKey === optInRevokedKey(key, grant),
  };
}

export type ConsentRecord = ReturnType<typeof createConsentRecord>;
