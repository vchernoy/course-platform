import type { ConsentRecord } from "./consent-record";
import type { ConsentStatus } from "./consent-texts";
import { createSaveQueue } from "./save-queue";

/** What the reader sees of the consent: the checkbox and a status line. */
export type ConsentView = {
  /** Checked only when it is certain that the values are remembered, or not certain that they are forgotten. */
  check(on: boolean): void;
  /** While a change of the consent is on its way the checkbox can't be used. */
  setBusy(busy: boolean): void;
  say(status: ConsentStatus | null): void;
};

/**
 * The rules of remembering a sensitive calculator's inputs: when a consent begins and ends, when the
 * inputs may be saved, and when what is saved is removed. Each consent has its own ID, the grant. A
 * page saves only under the grant it has seen or given itself; it never takes over another tab's.
 */
export function createLocalConsent({ record, stored, view, isIdentified, serialize }: {
  record: Pick<ConsentRecord, "locked" | "markRevoked" | "load" | "isAbout">;
  /** What the record held when the calculator started. */
  stored: { grant: string; revoked: boolean } | null;
  view: ConsentView;
  /** Whether the calculator's ID still names it alone. Two calculators must never share a record. */
  isIdentified: () => boolean;
  /** The record of this grant with the values on the page now; null when they are too large. */
  serialize: (grant: string) => string | null;
}) {
  let grant = stored?.revoked ? undefined : stored?.grant;
  /** A grant whose removal failed, for another try. */
  let revokeGrant: string | undefined;
  let disposed = false;

  const stopRemembering = () => {
    grant = undefined;
    view.check(false);
    view.say("changedElsewhere");
  };
  const removalFailed = (durable: boolean) => view.say(durable ? "recordMayRemain" : "removalUnconfirmed");
  const cleanupRevoked = (token: string) => {
    void record.locked(r => {
      // Only an explicit durable revocation marker authorizes this background cleanup.
      if (r.isRevoked(token)) r.remove(token);
    }).catch(() => { if (!disposed && !grant) removalFailed(true); });
  };

  const queue = createSaveQueue<{ grant: string; text: string }>({
    save: take => record.locked(r => {
      // Capture the latest accepted edit, not the (possibly unmounted) runtime.
      const job = take();
      if (!job || grant !== job.grant) return;
      if (!r.holds(job.grant)) {
        stopRemembering();
        return;
      }
      r.write(job.text);
      // A different tab can synchronously mark consent revoked while this
      // callback holds the lock. Never leave a stale write eligible to restore.
      if (r.isRevoked(job.grant)) {
        stopRemembering();
        r.remove(job.grant);
        return;
      }
      if (!disposed) view.say(null);
    }),
    failed: () => { if (!disposed && grant) view.say("notSaved"); },
  });

  function enable() {
    view.setBusy(true);
    view.check(false);
    view.say("savingConsent");
    void record.locked(r => {
      if (disposed) return;
      if (!isIdentified()) throw new Error("Ambiguous calculator ID");
      const next = crypto.randomUUID();
      // A new grant always uses this page's current inputs, never previous data.
      const text = serialize(next);
      if (text === null) throw new Error("Snapshot too large");
      r.create(next, text);
      grant = next;
      revokeGrant = undefined;
      view.check(true);
      view.say(null);
    }).catch(() => {
      grant = undefined;
      view.check(false);
      view.say("notSaved");
    }).finally(() => { if (!disposed) view.setBusy(false); });
  }

  function disable() {
    view.setBusy(true);
    const previous = grant ?? revokeGrant;
    grant = undefined; // Stop local writes immediately, even before the lock is acquired.
    revokeGrant = previous;
    queue.cancel();
    // Keep the pending visual state until actual deletion succeeds.
    const durable = !!previous && record.markRevoked(previous);
    view.check(!durable);
    view.say(durable ? "removing" : "turningOff");
    void record.locked(r => {
      if (!previous) throw new Error("No consent to revoke");
      const anotherGrant = r.remove(previous);
      revokeGrant = undefined;
      view.check(false);
      view.say(anotherGrant ? "anotherConsent" : "removed");
    }).catch(() => {
      // If storage denied both durable intent and deletion, keep a retryable
      // checked state; we cannot claim the browser will forget on reload.
      view.check(!durable);
      removalFailed(durable);
    }).finally(() => { if (!disposed) view.setBusy(false); });
  }

  /** Another tab may have ended this consent, also while this page was in the back/forward cache. */
  function reconcile() {
    if (!grant) return;
    const entry = record.load();
    if (entry?.grant === grant && !entry.revoked) return;
    stopRemembering();
    if (entry?.revoked) cleanupRevoked(entry.grant);
  }

  if (stored?.revoked) cleanupRevoked(stored.grant);

  return {
    isGiven: () => !!grant,
    change: (on: boolean) => on ? enable() : disable(),
    /** The reader changed an input or reset them all. */
    save() {
      if (!grant || disposed) return;
      if (!isIdentified()) {
        stopRemembering();
        return;
      }
      const text = serialize(grant);
      if (text === null) {
        view.say("notSaved");
        return;
      }
      queue.add({ grant, text });
    },
    reconcile,
    onStorage(event: Pick<StorageEvent, "key">) {
      if (grant && record.isAbout(event.key, grant)) reconcile();
    },
    /** The calculator is gone. What it has queued is still saved. */
    dispose() {
      disposed = true;
    },
  };
}
