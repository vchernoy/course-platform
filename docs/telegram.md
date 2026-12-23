# Telegram group for a stream

Each stream of a course can have its own private Telegram group. Only people with access to the course get in: payers, approved household members ([household.md](household.md)) and students added by hand. Telegram never shows a user's email, so the check goes through the student's sign-in on the site.

## How it works

1. On the course page or its Help page, a signed-in student presses **Join the Telegram group**.
2. That opens the bot with a one-time sign-in link, valid 30 minutes and carrying no email. The bot links this Telegram account to the student's account on the site, checks the student has access now, and sends a **personal invite link** (valid 24 hours).
3. The student taps it and sends a join request. The bot **approves it only if** it comes from the Telegram account linked to the student the link was made for, and the student still has access. A forwarded link is declined, and the person is told to go through the course page.
4. **Every day** a job removes everyone the bot let in who has no access any more: a refund, an ended `until`, a household member removed. They can come back through the site if access returns.
5. **You get a note** for each join, decline and removal: in Telegram, if `TELEGRAM_OWNER_CHAT_ID` is set, otherwise through the alert channels ([alerts.md](alerts.md)). Emails appear only in your private chat with the bot, never in the group.

The admin page `/admin/offerings/<slug>/telegram` shows the setup status, who is in the group (Telegram name and email), and who has access but hasn't joined.

## Setup, once per platform

1. In Telegram, talk to **@BotFather** → `/newbot`. Pick a name and a username ending in `bot`.
2. In Vercel → Settings → Environment Variables (Production), add:
   - `TELEGRAM_BOT_TOKEN`: the token BotFather gave you. Never paste it in a chat or a repository.
   - `TELEGRAM_BOT_USERNAME`: the bot's username, without `@`.
   - `TELEGRAM_WEBHOOK_SECRET`: a long random string, e.g. from a password manager; letters, digits, `_` and `-`, 16+ characters.
   - `CRON_SECRET`, if it isn't set yet (the daily job uses it).

   Then redeploy.
3. On `/admin/offerings/<slug>/telegram`, press **Connect the bot**. The bot is shared by the whole platform, so the button is only for owners of all offerings in `admins.yaml` (`platform` scope, or `offerings: ["*"]`).
4. Optional: to get notes in Telegram, send any message to your bot, find your chat id (for example with @userinfobot), and set `TELEGRAM_OWNER_CHAT_ID`.

## Setup, per stream

1. Create a **private group** for the stream.
2. Add the bot as an **admin** with "Invite users via link" and "Ban users".
3. Don't share the group's own invite link: in the group's **Invite Links**, revoke the primary link (Telegram makes a new one; keep it to yourself). The bot's personal links already ask for approval, so it approves only the student each link was made for. Telegram shows **Approve new members** only for public groups, so a private group doesn't need it.
4. The bot posts the group's id in the group. Put it in the course's `offering.yaml`:

   ```yaml
   telegram:
     chatId: "-1001234567890"
   ```

   After the next deploy, the course page shows **Join the Telegram group**.

## Notes

- The Bot API can't list a group's members. The bot knows only people who joined through it. With a new group per stream, that's everyone.
- One Telegram account per student. Linking another account replaces the old one, and the old one is removed from the groups.
- What is stored: the Telegram id, the username and the groups joined, in the student's state ([user-state.md](user-state.md): Upstash Redis keyed by their email, or private Clerk metadata without Redis). The daily backup copies the link to the users repository of a customer only for people in one of that customer's groups.

## Duplicate group IDs

Only one offering may reference a group. While a duplicate exists, the bot pauses
invitations, approvals and removals for that group. The admin page shows a pause
instead of looking up the group or showing its roster. The platform owner should
verify the intended offering with the group administrator and correct the conflicting
configuration before relying on automatic removals again.

### Proposed ownership check (#116)

A unique reference alone does not prove ownership. Before onboarding additional
customers to one bot, assign chat IDs to customers in platform-managed configuration.
Validate assignments across customers and reject unassigned groups before any chat
lookup, membership action or cleanup. Roll out first with an inventory and validation
report so the owner can verify existing mappings. A conflict must keep the group
paused and must never reveal another customer's identity. This assignment scheme
is a design proposal. Existing deployments still rely on reviewed configuration.
