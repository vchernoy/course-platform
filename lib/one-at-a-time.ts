/**
 * Asks a server one question at a time, for a preview that follows typing: while a request is out,
 * only the newest question waits for it, and only the newest one gets its answer (or null, when the
 * request failed). The returned function calls the question off: a late answer is then dropped.
 */
export function oneAtATime<Q, A>(send: (question: Q) => Promise<A>): (question: Q, answered: (answer: A | null) => void) => () => void {
  type Job = { question: Q; answered: (answer: A | null) => void };
  let newest: Job | null = null;
  let waiting: Job | null = null;
  let busy = false;

  async function work() {
    busy = true;
    try {
      while (waiting) {
        const job: Job = waiting;
        waiting = null;
        const answer = await send(job.question).catch(() => null);
        if (newest === job) job.answered(answer);
      }
    } finally {
      busy = false;
    }
  }

  return (question, answered) => {
    const job = { question, answered };
    newest = waiting = job;
    if (!busy) void work();
    return () => {
      if (newest === job) newest = null;
      if (waiting === job) waiting = null;
    };
  };
}
