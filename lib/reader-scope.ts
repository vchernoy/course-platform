import { createHash } from "node:crypto";
import { auth } from "@clerk/nextjs/server";

/**
 * Whose calculator values (#334), bookmarks, recent articles and reading marks (#347) a page may
 * restore from the browser: a short one-way hash of the account id, put into the storage key
 * (lib/active-inputs.ts), so two people who share a browser don't see each other's. It separates readers; it isn't a secret and grants nothing. The
 * prefix keeps it different from every other hash of the same id (lib/code-link-stats.ts).
 */
export function readerScope(userId: string): string {
  return createHash("sha256").update(`ap-reader:${userId}`).digest("base64url").slice(0, 16);
}

/** The signed-in reader's scope; undefined when nobody is signed in. Reads the request. */
export async function currentReaderScope(): Promise<string | undefined> {
  const { userId } = await auth();
  return userId ? readerScope(userId) : undefined;
}
