# Email list (Kit): "notify me about the next class"

The email list lives in **Kit** (kit.com), in the customer's own account. The platform fills it
automatically; the owner writes and sends announcements in Kit. Nobody exports or imports CSV files.

## How people get on the list

| Who | How | Kit tag |
|---|---|---|
| A visitor who wants to hear about new classes | **Notify me** form on the course page (`/p/<slug>`) and on site pages (`<NotifyMe />`) | `interested: all` (or `interested: <topic>`) |
| A signed-in user | The same form, one click: their verified account email is used | same |
| A buyer | Added automatically after payment | `student: <offering>` |
| Past students and existing students | One-time import (below) | `group: <name>` for each group in `discounts.yaml` (its emails, group files such as `xl-course-students`, and its `offerings:` history), `student: <offering>` |

- **No confirmation email** (the owner's choice): signed-in emails are already verified; a hidden
  field stops bots; addresses that bounce are dropped by Kit.
- **Every Kit email has an unsubscribe link.** People who unsubscribed (or bounced) are left alone by
  purchases, the import and the form: Kit's API can't reactivate a subscriber, so the form tells them
  so instead of pretending, and the owner can restore them in Kit by hand if they ask.
- **A copy stays with you:** each sign-up by a **signed-in** visitor is also written to the users
  repository as `config/subscribers/<topic>/<hash>.yaml` (email, topic, page, time), so the list
  doesn't depend on Kit alone. Anonymous sign-ups are in Kit only: the form is open to anyone, and a
  script posting it in a loop must not use up the GitHub token that records payments (#89).

## Sending an announcement

In Kit: **Send → Broadcasts → New broadcast**, choose the recipients by tag (for example
`interested: all` + `group: xl-course-students`), write the email, send a test to yourself, then send
or schedule it.

Reminders for a class go to the tag `student: <offering>`. Link to the lesson page rather than to Zoom:
students sign in there and get the Zoom link and **Add to calendar** buttons
([content-layout.md](content-layout.md#live-sessions)).

## Setup (once)

1. Create a free Kit account (kit.com). The free plan covers up to 10,000 subscribers.
2. In Kit: **Settings → Developer → API Keys → Add a new key** (V4).
3. Put the key in **Vercel** (Production): `KIT_API_KEY_<CUSTOMER>`, for vchernoy `KIT_API_KEY_VCHERNOY`.
   Redeploy. The Notify me form appears on course pages from then on (it's hidden without a key).
4. Put the same key in **GitHub → course-platform → Settings → Secrets → Actions** as
   `KIT_API_KEY_VCHERNOY`, then run **Actions → Import known people into Kit**: first with
   *apply* unchecked (it prints counts only), then with *apply* checked. It takes a few minutes
   (Kit allows about 120 requests a minute). Re-running it is safe.

## On a site page

```mdx
<NotifyMe />
<NotifyMe title="Next class in spring" text="We'll email you when enrollment opens." topic="investing-basics" />
```

`topic` (optional, a slug) becomes the tag `interested: <topic>`; the default is `all`.
