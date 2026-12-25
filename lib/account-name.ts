/**
 * People's names as kept next to their email (#400): the signed-in account's name, and names from
 * other places (an email's From line, a form) made safe to store and show. A name is only ever a
 * label: nothing is matched, allowed or looked up by it. Pure.
 */
import { MAX_NAME } from "@/lib/contact-shared";

type ClerkNames = { firstName?: string | null; lastName?: string | null; fullName?: string | null };

/** Marks that change the direction of the text around them, and invisible fillers. */
const INVISIBLE = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\u3164\ufeff\uffa0]/g;

/** Something to read: some characters count as letters but show nothing (Hangul fillers). */
const readable = (s: string) => /[\p{L}\p{N}]/u.test(s.replace(/\p{Default_Ignorable_Code_Point}/gu, ""));

/**
 * One line, at most MAX_NAME characters (cut, never refused: a name must not stop what it comes
 * with), without control characters. Undefined when nothing readable is left, or when it is an email address
 * or a link rather than a name.
 */
export function cleanName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const name = raw
    // Longer than any name: the rest isn't worth cleaning.
    .slice(0, MAX_NAME * 10)
    .replace(/\p{Cc}/gu, " ")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME)
    // Half of a character, from the cut or from the source.
    .replace(/\p{Cs}/gu, "")
    .trim();
  if (!readable(name) || /@|:\/\/|\bwww\./i.test(name)) return undefined;
  return name;
}

/**
 * The name on a Clerk account: first and last, else the full name. Never the email or the username.
 * Undefined when the account has none (Clerk asks for one only if its settings say so).
 */
export function accountName(user: ClerkNames | null | undefined): string | undefined {
  if (!user) return undefined;
  const parts = [user.firstName, user.lastName].filter((p): p is string => typeof p === "string").join(" ");
  return cleanName(parts) ?? cleanName(user.fullName);
}

/**
 * The first word of a name, for the email list's greeting ("Hi Ann,"). Undefined for anything that
 * could read as an address, a link or a template tag in an email.
 */
export function firstNameOf(name: string | undefined): string | undefined {
  const first = cleanName(name)?.split(" ")[0];
  return first && readable(first) && !/[:/\\<>{}[\]|%]|\.\p{L}{2,}/u.test(first) ? first : undefined;
}
