import type { Metadata } from "next";
import Link from "next/link";
import { MailtoLink } from "@/components/MailtoLink";
import { LegalPage } from "@/components/legal/LegalPage";
import { PLATFORM_CONTACT_EMAIL, PLATFORM_NAME } from "@/lib/brand";

export const metadata: Metadata = { title: `Terms of use · ${PLATFORM_NAME}` };

export default function TermsPage() {
  const mail = <MailtoLink email={PLATFORM_CONTACT_EMAIL} />;
  return (
    <LegalPage title="Terms of use" updated="December 3, 2026">
      <p>
        By using {PLATFORM_NAME} you agree to these terms. Each course page also states its price, schedule, how long access lasts
        and its refund terms; those apply to that course.
      </p>

      <h2>Your account</h2>
      <p>
        Keep your sign-in details to yourself. Course access is personal and tied to the email you enrolled with; please don&apos;t
        share your account, class links or recordings.
      </p>

      <h2>Courses and content</h2>
      <p>
        Lessons, recordings, calculators and materials are for your personal learning. You may not copy, resell or publish them.
        Content belongs to its authors.
      </p>

      <h2>Educational only</h2>
      <p>
        Courses and calculators are educational illustrations, not financial, tax, legal or investment advice. Numbers in calculators
        are assumptions, not predictions. Decide for yourself or consult a professional.
      </p>

      <h2>Payments and refunds</h2>
      <p>
        Payments are processed by Stripe. Refunds follow the terms on the course page; to ask for one, write to {mail}. A refunded
        enrollment loses access to the course.
      </p>

      <h2>Availability and liability</h2>
      <p>
        We work to keep the site and classes available but cannot guarantee it at all times. To the extent the law allows, the site
        is provided &quot;as is&quot;, and our liability is limited to the amount you paid for the course concerned.
      </p>

      <h2>Changes and contact</h2>
      <p>
        We may update these terms; the date above shows the latest version. See also the <Link href="/privacy">privacy policy</Link>.
        Questions: {mail}.
      </p>
    </LegalPage>
  );
}
