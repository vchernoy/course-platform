import type { Metadata } from "next";
import { MailtoLink } from "@/components/MailtoLink";
import { LegalPage } from "@/components/legal/LegalPage";
import { PLATFORM_CONTACT_EMAIL, PLATFORM_DOMAIN, PLATFORM_NAME } from "@/lib/brand";
import { REF_COOKIE, REF_COOKIE_MAX_AGE, VISITOR_COOKIE } from "@/lib/referral-attribution";

export const metadata: Metadata = { title: `Privacy policy · ${PLATFORM_NAME}` };

const COOKIE_DAYS = REF_COOKIE_MAX_AGE / 86_400;

export default function PrivacyPage() {
  const mail = <MailtoLink email={PLATFORM_CONTACT_EMAIL} />;
  return (
    <LegalPage title="Privacy policy" updated="December 30, 2026">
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
          record of the enrollment: your email and name, the course, the date, the amount, Stripe&apos;s reference and, if you came
          through someone&apos;s referral link, whose link it was. If the buyer asks us to add a member of their household, we also
          keep that person&apos;s email.
        </li>
        <li>
          <strong>Email updates:</strong> if you ask to hear about new classes, in a form on the site or by ticking the box when you
          enroll, we add your email, and your first name if we have it, to our mailing list at Kit, tagged with the course or topic.
          Buying a course doesn&apos;t add you by itself. Every email from the list has an unsubscribe link. Emails about a course
          you are enrolled in, such as the welcome email and class reminders, are separate from the list.
        </li>
        <li>
          <strong>Messages:</strong> what you write to us on a course&apos;s Help page, in a contact form or by replying to our
          emails, with your name and email, and our answers.
        </li>
        <li>
          <strong>Telegram:</strong> if you join a course&apos;s Telegram group through our bot, your Telegram id and username, and
          the groups you joined.
        </li>
        <li>
          <strong>Your course work:</strong> when you use a course, we keep which pages you marked as done, your latest self-test
          scores and the last page you opened, so you can continue where you left off. We also keep a dated log of your use of the
          course: the pages you opened and marked as done, the self-tests you took and their scores, about how many minutes of a
          recording you played, and when you opened the link to a live class. For each page, self-test, recording or live class the
          log has at most a few lines a day, with the first and the last time and how often. It is not a record of every click, and
          it holds no IP address and no details of your device.
        </li>
        <li>
          <strong>Technical data:</strong> our hosting (Vercel) and video delivery (Bunny) receive your IP address and browser details
          to serve pages and recordings, and keep short-lived logs. Live classes run on Zoom under Zoom&apos;s own policy; for some
          classes we give Zoom your name and email, to make your personal link. To stop spam, when someone opens a referral link, or
          sends a contact or sign-up form without signing in, we turn their IP address into a code and keep the code for up to two
          days.
        </li>
        <li>
          <strong>Page views:</strong> we count visits with Vercel Web Analytics. For each page view it records the page, the site you
          came from, your approximate location, and the type of your device, system and browser. It sets no cookies. To count visitors,
          Vercel makes a temporary code from the request, which it says it discards after 24 hours.
        </li>
      </ul>

      <h2>Cookies and local settings</h2>
      <p>We use no advertising cookies, and we don&apos;t follow you on other sites. These are the cookies the site uses:</p>
      <ul>
        <li>
          <strong>Sign-in and security:</strong> Clerk, our sign-in service, sets cookies when you open a page, even if you
          don&apos;t sign in. They keep you signed in and help to stop bots. Some last up to 400 days.
        </li>
        <li>
          <strong>Enrolling:</strong> a cookie that gives you access right after a payment, for up to 6 hours, and one that remembers
          for 10 minutes that you ticked the box for email updates.
        </li>
        <li>
          <strong>Referral links:</strong> if you open a course through someone&apos;s referral link, the cookie{" "}
          <code>{REF_COOKIE}</code> keeps for {COOKIE_DAYS} days which course it was, whose link you used and when. If you enroll, that
          person may get a reward. When you sign in, we also save this with your account.
        </li>
        <li>
          <strong>Counting visitors:</strong> a referral link, or a link with a discount code, also sets the cookie{" "}
          <code>{VISITOR_COOKIE}</code>: a random number, kept for {COOKIE_DAYS} days. We use it only to estimate how many different
          people opened these links. We don&apos;t connect it to your name, email or account.
        </li>
        <li>
          <strong>Course editors:</strong> a cookie that remembers the &quot;view as&quot; mode.
        </li>
      </ul>
      <p>
        Your browser&apos;s local storage keeps your display preferences (page style, Russian notes), the numbers you enter in
        calculators, and your bookmarks and recently read articles. They stay in your browser; we don&apos;t receive them.
      </p>

      <h2>How we use it</h2>
      <p>
        To let you sign in, give you access to the courses you bought or were enrolled in, send you the emails you asked for or that
        concern your course, answer you, and keep the site secure. We use the log of your course use to answer questions about your
        purchase. If a payment is disputed with your bank, we may send Stripe the parts of the log, your enrollment and your
        messages about that course that show the course was provided and used; Stripe passes them on to the bank. We use referral
        records to credit the person whose link you used; they see how many people opened it, signed up and enrolled, but not who.
        We do not sell your data or use it for advertising. What Google shares when you sign in with it becomes part of your account
        here; we use it only as this policy describes for your name and email.
      </p>

      <h2>Who processes it</h2>
      <p>
        Clerk (sign-in), Stripe (payments), Kit (the mailing list), Resend (the emails the site sends, and replies to them),
        Cloudflare (the mail you send to our addresses), Vercel (hosting and visit counts), Upstash (the database that holds your
        course work), Bunny (video), Zoom (live classes), Telegram (course groups, if you join one) and GitHub (where course
        content, enrollment records, mailing list sign-ups and messages are stored, in private repositories, with a daily private
        copy of your course work). The author of a course you bought or were enrolled in can see your enrollment (name, email, date,
        amount), changes to your access, whose referral link you used, your messages about the course, your Telegram username if you
        joined its group, your self-test scores and the log of your use of that course, to run the course and to answer payment
        disputes. They can&apos;t see your use of other authors&apos; courses.
      </p>

      <h2>How long we keep it and your choices</h2>
      <p>
        We keep your account and enrollments while you have access to a course and as long as needed for accounting and refunds. The
        log of your course use is deleted automatically about one year after your access to the course ends or, if your access has
        no end date, about one year after you last used the course. If you use the course again, or your access is interrupted, the
        year starts again, and if we can&apos;t read our own access records for a while, we may keep the log about a month longer.
        Each daily copy of this log is deleted after about seven days; if the newer copies look incomplete, we keep the last good
        one for up to about 30 days.
      </p>
      <p>
        You can ask us at any time for a copy of your data, to correct it, or to delete it; write to {mail}. You can leave the
        mailing list with the link in any of its emails.
      </p>
      <p>
        When you ask us to delete your data, we delete your account, your course work and the log of your course use, take you off
        the mailing list, and remove your enrollments and messages from the records the site uses. Some things stay:
      </p>
      <ul>
        <li>
          What we need for accounting, refunds and payment disputes, such as the record of a payment. Stripe also keeps its own records.
        </li>
        <li>
          Older versions of the records we removed. Enrollments, sign-ups and messages are files in a private GitHub repository, and its
          history keeps earlier versions. Older builds of the site, kept at Vercel, can contain them too. The site doesn&apos;t use
          these copies, and only people who manage that repository or the site&apos;s hosting can open them.
        </li>
      </ul>

      <h2>Children</h2>
      <p>The site is not directed to children under 13, and we do not knowingly collect their data.</p>

      <h2>Changes and contact</h2>
      <p>
        If this policy changes, we will update this page and its date. Questions: {mail}.
      </p>
    </LegalPage>
  );
}
