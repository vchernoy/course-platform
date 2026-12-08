import type { Metadata } from "next";
import { MailtoLink } from "@/components/MailtoLink";
import { LegalPage } from "@/components/legal/LegalPage";
import { PLATFORM_CONTACT_EMAIL, PLATFORM_DOMAIN, PLATFORM_NAME } from "@/lib/brand";

export const metadata: Metadata = { title: `Privacy policy · ${PLATFORM_NAME}` };

export default function PrivacyPage() {
  const mail = <MailtoLink email={PLATFORM_CONTACT_EMAIL} />;
  return (
    <LegalPage title="Privacy policy" updated="December 3, 2026">
      <p>
        {PLATFORM_NAME} ({PLATFORM_DOMAIN}) hosts online courses, live classes and pages published by course authors. This policy
        explains what we collect when you use the site, why, and what you can ask us to do with it.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your account:</strong> your email address and name, and, if you sign in with Google, the basic profile Google
          shares (name, email, profile picture). Sign-in is handled by Clerk.
        </li>
        <li>
          <strong>Purchases:</strong> when you buy a course, Stripe processes the payment. We never see or store your card. We keep a
          record of the enrollment: your email and name, the course, the date, the amount and Stripe&apos;s reference.
        </li>
        <li>
          <strong>Email updates:</strong> if you ask to hear about new classes, or when you buy a course, your email and first name
          are added to our mailing list at Kit, tagged with the course. Every email has an unsubscribe link.
        </li>
        <li>
          <strong>Technical data:</strong> our hosting (Vercel) and video delivery (Bunny) receive your IP address and browser details
          to serve pages and recordings, and keep short-lived logs. Live classes run on Zoom under Zoom&apos;s own policy.
        </li>
      </ul>

      <h2>Cookies and local settings</h2>
      <p>
        We use only what the site needs: sign-in session cookies (Clerk), a short-lived cookie that gives you access right after a
        payment, and, for course editors, a cookie that remembers the &quot;view as&quot; mode. Your display preferences (page style,
        Russian notes) are kept in your browser&apos;s local storage. We use no advertising or tracking cookies and no third-party
        analytics.
      </p>

      <h2>How we use it</h2>
      <p>
        To let you sign in, give you access to the courses you bought or were enrolled in, send you the emails you asked for or that
        concern your course, answer you, and keep the site secure. We do not sell your data or use it for advertising. Data you
        receive through Google sign-in is used only for signing you in.
      </p>

      <h2>Who processes it</h2>
      <p>
        Clerk (sign-in), Stripe (payments), Kit (email), Vercel (hosting), Bunny (video), Zoom (live classes) and GitHub (where course
        content and enrollment records are stored, in private repositories). The author of a course you bought can see your
        enrollment (name, email, date) to run the course.
      </p>

      <h2>How long we keep it and your choices</h2>
      <p>
        We keep your account and enrollments while you have access to a course and as long as needed for accounting and refunds. You
        can ask us at any time for a copy of your data, to correct it, or to delete your account and enrollments; write to {mail}.
        You can unsubscribe from emails with the link in any of them.
      </p>

      <h2>Children</h2>
      <p>The site is not directed to children under 13, and we do not knowingly collect their data.</p>

      <h2>Changes and contact</h2>
      <p>
        If this policy changes, we will update this page and its date. Questions: {mail}.
      </p>
    </LegalPage>
  );
}
