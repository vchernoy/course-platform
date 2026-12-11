import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** Addresses from storage in admin `mailto:` links (contact messages, Help questions): never more recipients. */
vi.mock("@/lib/contact-actions", () => ({ setContactStatusAction: async () => undefined }));

import { ContactMessageList } from "@/components/admin/ContactMessageList";
import { MailtoLink } from "@/components/MailtoLink";
import type { ContactWithStatus } from "@/lib/contact";

const BAD = "visitor@example.com?bcc=attacker%40evil.example.com";
const msg = (email: string): ContactWithStatus => ({
  id: "20270302-0123456789ab-1",
  site: "promo",
  page: "index",
  email,
  verified: false,
  message: "Hello",
  at: "2027-03-02T10:00:00.000Z",
  status: "new",
});

describe("mailto links from stored addresses", () => {
  it("a stored bad address shows as text, with no mailto link", () => {
    for (const html of [renderToStaticMarkup(<ContactMessageList messages={[msg(BAD)]} />), renderToStaticMarkup(<MailtoLink email={BAD} />)]) {
      expect(html).not.toContain("mailto:");
      expect(html).not.toMatch(/href="[^"]*bcc/);
      expect(html).toContain("data-unsafe-email");
    }
    for (const email of ["a@example.com?cc=b@evil.example.com", "a@example.com?subject=x&body=y", "a@b@example.com"]) {
      expect(renderToStaticMarkup(<MailtoLink email={email} />)).not.toContain("mailto:");
    }
  });

  it("a good address gets an encoded mailto link (Help questions use the same component)", () => {
    expect(renderToStaticMarkup(<ContactMessageList messages={[msg("pat+x@example.com")]} />)).toContain('href="mailto:pat%2Bx@example.com"');
    expect(renderToStaticMarkup(<MailtoLink email="pat@example.com" subject="Re: a&b" />)).toContain('href="mailto:pat@example.com?subject=Re%3A%20a%26b"');
  });
});

describe("where a visitor's answer lands (the note under the reply box)", () => {
  it("with replies by email set up: back in the admin; otherwise the support address", () => {
    const html = () => renderToStaticMarkup(<ContactMessageList messages={[msg("pat@example.com")]} />);
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "");
    expect(html()).toContain("replies to it come to your support address");
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "in.example.com");
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "whsec_dGVzdA==");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("REFERRAL_SECRET", "test-secret");
    expect(html()).toContain("their reply shows up here");
    vi.unstubAllEnvs();
  });
});
