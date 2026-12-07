import { normalizeEmail } from "@/lib/students";

type ClerkEmail = { emailAddress: string; verification?: { status?: string | null } | null };
type ClerkUserEmails = { primaryEmailAddress?: ClerkEmail | null; emailAddresses?: ClerkEmail[] };

const isVerified = (addr: ClerkEmail | null | undefined): addr is ClerkEmail =>
  addr?.verification?.status === "verified";

/**
 * The email that access decisions use (allowlists, enrollments, admins): the primary address when
 * it is verified, otherwise the first verified one. An address the user hasn't verified never counts,
 * whatever sign-up settings Clerk has (#91).
 */
export function verifiedAccountEmail(user: ClerkUserEmails): string | undefined {
  const addr = isVerified(user.primaryEmailAddress) ? user.primaryEmailAddress : user.emailAddresses?.find(isVerified);
  return addr ? normalizeEmail(addr.emailAddress) : undefined;
}

/** Every verified address of the account (and the primary one with `withPrimary`, verified or not). */
export function accountEmails(user: ClerkUserEmails, opts: { withPrimary?: boolean } = {}): string[] {
  const out = new Set<string>();
  if (opts.withPrimary && user.primaryEmailAddress?.emailAddress) out.add(normalizeEmail(user.primaryEmailAddress.emailAddress));
  for (const a of [user.primaryEmailAddress, ...(user.emailAddresses ?? [])]) if (isVerified(a)) out.add(normalizeEmail(a.emailAddress));
  return [...out];
}
