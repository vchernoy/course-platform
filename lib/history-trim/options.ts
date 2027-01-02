/** The arguments of scripts/trim-users-history.ts. */
import { parseArgs } from "node:util";
import { TrimError } from "./git";

/** At least 6: a card dispute can arrive months after a payment. At most 10 years. */
const MONTHS = { usual: "12", min: 6, max: 120 };

export const USAGE = [
  "usage: trim-users-history <repository> --branch <name> [--months <number>] [--dry-run | --push [--drop-side-commits]]",
  `       --months: ${MONTHS.min} to ${MONTHS.max}, usually ${MONTHS.usual}. No value may start with "-", and the address may not hold a password or token.`,
].join("\n");

/** Throws `USAGE`, which doesn't repeat what was typed. */
function parse(args: string[]) {
  const text = { type: "string" } as const;
  const flag = { type: "boolean" } as const;
  try {
    return parseArgs({ args, allowPositionals: true, options: { branch: text, months: text, push: flag, "dry-run": flag, "drop-side-commits": flag } });
  } catch {
    throw new TrimError(USAGE);
  }
}

/** Git reads a value that starts with "-" as one of its options. */
const isValue = (v: string) => v !== "" && !v.startsWith("-");

const hasPassword = (address: string) => /^https?:\/\/[^/]*@/i.test(address);

function monthsOf(text: string): number | null {
  const months = /^\d{1,3}$/.test(text) ? Number(text) : 0;
  return months >= MONTHS.min && months <= MONTHS.max ? months : null;
}

export function readArguments(args: string[]): { repository: string; branch: string; months: number; push: boolean; dropSideCommits: boolean } {
  const { values, positionals } = parse(args);
  const { branch = "", push = false, "drop-side-commits": dropSideCommits = false } = values;
  const [repository = "", ...rest] = positionals;
  const months = monthsOf(values.months ?? MONTHS.usual);
  const clear = !rest.length && !(push && values["dry-run"]);
  if (!clear || !months || !isValue(repository) || !isValue(branch) || hasPassword(repository)) throw new TrimError(USAGE);
  return { repository, branch, months, push, dropSideCommits };
}
