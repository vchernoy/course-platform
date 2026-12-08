import { canAdminMutateOffering, canAdminMutateSite } from "@/lib/admin-auth";
import type { ContactMessage } from "@/lib/contact";

/**
 * Who may change or answer a contact-form message: the site's owners and editors, or (from a
 * course's Questions page, `offering`) the course's for a message about that course, wherever the
 * form is. `message` is the stored message (undefined when there is none: refused, except for the
 * site's team).
 */
export function canAdminActOnContact(email: string | undefined, site: string, offering: string | undefined, message: Pick<ContactMessage, "offering"> | undefined): boolean {
  if (!email) return false;
  if (canAdminMutateSite(email, site)) return true;
  return Boolean(offering && message && message.offering === offering && canAdminMutateOffering(email, offering));
}
