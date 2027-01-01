/**
 * Saves one job at a time. Of the jobs that come while a save waits or runs, only the latest is saved.
 * `save` must call `take` when it may really write, e.g. once it holds the lock: the job can have been
 * replaced, or cancelled, since.
 */
export function createSaveQueue<Job extends object>({ save, failed }: {
  save: (take: () => Job | undefined) => Promise<void>;
  /** The job is lost; the next one is saved as usual. */
  failed: () => void;
}) {
  let next: Job | undefined;
  let saving = false;
  function take() {
    const job = next;
    next = undefined;
    return job;
  }
  function drain() {
    if (saving || !next) return;
    saving = true;
    void save(take).catch(() => {
      next = undefined;
      failed();
    }).finally(() => {
      saving = false;
      drain();
    });
  }
  return {
    add(job: Job) {
      next = job;
      drain();
    },
    cancel() {
      next = undefined;
    },
  };
}
