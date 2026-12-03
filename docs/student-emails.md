# Emails to students

| Email | Sent by | When |
|---|---|---|
| Payment receipt | **Stripe** | Right after paying. Turn it on in Stripe → **Settings → Customer emails → Successful payments** (separately in Sandbox and in live mode). |
| **You're enrolled** (welcome) | The platform, through [Resend](https://resend.com) | Once, right after the payment is recorded |
| Reminders, class news | You, in **Kit** (tag `student: <offering>`) | When you send them ([email-list.md](email-list.md)) |

## The welcome email

It has:
- your own words from `content/offerings/<slug>/welcome.txt`, if there is one (any language; blank
  lines separate paragraphs);
- "You're enrolled in <course>", the link to the course and how to sign in (the same email, or Google);
- the next live session: date and time in PT, MT, CT and ET, with a pointer to the course page for the
  Zoom link and **Add to calendar** (no Zoom link in the email itself: emails get forwarded);
- when access ends, if it does;
- "Questions? Just reply to this email."

Setup: the same Resend account and verified `activepress.app` domain as for alerts
([alerts.md](alerts.md#email-resend)), `RESEND_API_KEY` in Vercel. Optional, per customer (`VCHERNOY`
for invest4every1):

- `EMAIL_FROM_VCHERNOY`, e.g. `invest4every1 <hello@activepress.app>` (default
  `ActivePress <hello@activepress.app>`);
- `EMAIL_REPLY_TO_VCHERNOY`, where replies go (default `support@activepress.app`, which Cloudflare
  forwards to you).

Without `RESEND_API_KEY` nothing is sent; buyers still get Stripe's receipt and the thanks page.
