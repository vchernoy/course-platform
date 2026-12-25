# Email list (Kit): "notify me about the next class"

The email list lives in **Kit** (kit.com), in the customer's own account. The platform adds only
people who asked for emails; the owner writes and sends announcements in Kit. Buying a class or
being on an old list is not, by itself, consent to a mailing list ([Kit's rules](https://help.kit.com/en/articles/3038130-acceptable-use-policy)).

## How people get on the list

| Who | How | Kit tag |
|---|---|---|
| A visitor who wants to hear about new classes | **Notify me** form on the course page (`/p/<slug>`) and on site pages (`<NotifyMe />`) | `interested: all` (or `interested: <topic>`) |
| A signed-in user | The same form, one click: their verified account email is used | same |
| A buyer who ticked **Email me about future classes** (under the pay button, unticked by default; also for enrolling with a credit) | Added after payment; the record keeps `newsOptIn: true` as proof | `student: <offering>` |
| Past students and existing students | Only with the import's **lists** option (below), after you've checked consent | `group: <name>` for each group in `discounts.yaml` (its emails, group files such as `xl-course-students`, and its `offerings:` history), `student: <offering>` |

Not added: buyers who didn't tick the box, and household members (the payer typed their address).
They still get the welcome email and class emails from the platform; they can join the list with
**Notify me**.

- **No confirmation email** (the owner's choice): signed-in emails are already verified; a hidden
  field stops bots; addresses that bounce are dropped by Kit.
- **Every Kit email has an unsubscribe link.** People who unsubscribed (or bounced) are left alone by
  purchases, the import and the form: Kit's API can't reactivate a subscriber, so the form tells them
  so instead of pretending, and the owner can restore them in Kit by hand if they ask.
- **A copy stays with you:** each sign-up by a **signed-in** visitor is also written to the users
  repository as `config/subscribers/<topic>/<hash>.yaml` (email, the account's name if it has one, topic, page, time), so the list
  doesn't depend on Kit alone. Anonymous sign-ups are in Kit only: the form is open to anyone, and a
  script posting it in a loop must not use up the GitHub token that records payments (#89).
- **Names:** signed out, the form has an optional name. Its first word becomes the subscriber's first name
  in Kit, only for an address Kit doesn't have yet, that has no account and that isn't in your records here
  (a payment, a credit, access given by hand, a household, a past purchase): anyone can
  type anyone's email, so a typed name never changes a known person's. If Clerk fails or takes longer
  than 2.5 seconds, the sign-up goes on without the name. Signed in, or enrolling with a credit, the
  name from their checkout or account only fills an empty first name in Kit. Only the name given at a
  paid checkout replaces the one there.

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
4. Optional: put the same key in **GitHub → course-platform → Settings → Secrets → Actions** as
   `KIT_API_KEY_VCHERNOY` to run **Actions → Import known people into Kit**. By default it adds
   buyers who ticked the box (useful if Kit was down when they paid). First run it with *apply*
   unchecked (it prints counts only), then with *apply* checked. Re-running it is safe.

### Moving an old list (XL, MailerLite)

Turn on the import's **lists** option only after both steps:

1. **Unsubscribes first.** Export the unsubscribed and bounced people from the old service and import
   them into Kit marked as unsubscribed (see Kit's help on importing subscribers). The import never
   re-subscribes anyone who isn't active in Kit, so this keeps them off the list. The platform can't see the old service's unsubscribes on its own.
2. **Consent.** Keep only people who agreed to news emails (for example, a sign-up form or a checkbox
   on the old platform). Remove the others from the group files, or leave **lists** off.

## On a site page

```mdx
<NotifyMe />
<NotifyMe title="Next class in spring" text="We'll email you when enrollment opens." topic="investing-basics" />
```

`topic` (optional, a slug) becomes the tag `interested: <topic>`; the default is `all`.
`lang="ru"` gives the form's own words (title, text, button, the messages after sending) in Russian;
`title`, `text` and `button` override them:

```mdx
<NotifyMe lang="ru" />
<NotifyMe lang="ru" title="Узнать о старте курса" button="Сообщить мне" />
```
