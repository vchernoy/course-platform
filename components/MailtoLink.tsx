import { mailtoHref } from "@/lib/email-address";

/**
 * A `mailto:` link built safely (lib/email-address.ts mailtoHref). An address that isn't a strict
 * single address, such as one stored before the check or edited by hand, shows as plain text with no
 * link, so it can never add recipients, headers or a subject to a reply.
 */
export function MailtoLink({ email, className, subject }: { email: string; className?: string; subject?: string }) {
  const href = mailtoHref(email, subject !== undefined ? { subject } : {});
  if (!href) {
    return (
      <span className={className} data-unsafe-email title="Not a plain email address: no link">
        {email}
      </span>
    );
  }
  return (
    <a href={href} className={className}>
      {email}
    </a>
  );
}
