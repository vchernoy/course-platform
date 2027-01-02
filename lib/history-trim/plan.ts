/** Which commits stay when old history is trimmed. Only ids, dates and parents: no git here. */
import { addDuration } from "../dates";

/** `at`: when it was committed, in Unix seconds. */
export type Commit = { id: string; at: number; parents: string[] };

export type TrimPlan = {
  /** The last commit before the limit: its files become the starting commit. None when nothing is that old. */
  start?: Commit;
  /** The commits that stay, each after its parents. A parent that is neither here nor `start` is dropped. */
  stay: Commit[];
  /** Commits before the limit, with `start`. */
  older: number;
  /** Later commits that don't stay: side branches that began before `start`. */
  leftOut: number;
};

/** The day (UTC) from which history stays. */
export function limitDay(now: Date, months: number): string {
  return addDuration(now.toISOString().slice(0, 10), { count: -months, unit: "month" });
}

export const secondsOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

/** Reads `git rev-list --timestamp --parents`: "<seconds> <id> <parent>…" on each line. */
export function parseHistory(text: string): Commit[] {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [at, id, ...parents] = line.split(" ");
      return { id: id!, at: Number(at), parents };
    });
}

/**
 * The commits from the limit on. A commit counts as at least as late as those it is built on, so one
 * with a wrong old date doesn't take the newer commits before it along: when in doubt, history stays.
 */
function laterCommits(history: Commit[], limit: number): Commit[] {
  const latest = new Map<string, number>();
  return history.filter((c) => {
    const at = Math.max(c.at, ...c.parents.map((p) => latest.get(p)!));
    latest.set(c.id, at);
    return at >= limit;
  });
}

/**
 * The later commits that are built on `start`, or on no older commit at all. A side branch from before
 * `start` isn't: its versions can hold files that were deleted before the limit.
 */
function builtOn(start: Commit, later: Commit[]): Commit[] {
  const stays = new Set([start.id]);
  return later.filter((c) => {
    if (c.parents.length && !c.parents.some((p) => stays.has(p))) return false;
    stays.add(c.id);
    return true;
  });
}

/**
 * The last commit before the limit. With merges there can be one on each line of work, and the order of
 * a merge's parents doesn't tell which line is the branch itself (`git pull` puts the local one first):
 * take the one with the most later commits, then the latest.
 */
function startingPoint(history: Commit[], later: Commit[]): Commit | undefined {
  if (!later.length) return history.at(-1);
  const isLater = new Set(later.map((c) => c.id));
  const hasLaterChild = new Set(later.flatMap((c) => c.parents));
  return history
    .filter((c) => hasLaterChild.has(c.id) && !isLater.has(c.id))
    .map((c) => ({ c, count: builtOn(c, later).length }))
    .sort((a, b) => b.count - a.count || b.c.at - a.c.at)[0]?.c;
}

/** `history`: every commit of the branch, each after its parents. */
export function planTrim(history: Commit[], limit: number): TrimPlan {
  const later = laterCommits(history, limit);
  const start = startingPoint(history, later);
  const stay = start ? builtOn(start, later) : later;
  return { start, stay, older: history.length - later.length, leftOut: later.length - stay.length };
}
