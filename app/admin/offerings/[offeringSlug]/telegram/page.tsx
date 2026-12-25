import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminConnectTelegramBot, canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { PLATFORM_URL } from "@/lib/brand";
import { customerOfOffering } from "@/lib/content-roots";
import { Person } from "@/components/admin/Person";
import { loadPersonNames } from "@/lib/person-names";
import { loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { loadStudentsForCustomer, normalizeEmail, studentAllowsOffering, todayUtc } from "@/lib/students";
import { TelegramApi, telegramConfig } from "@/lib/telegram";
import { connectTelegramWebhookAction } from "@/lib/telegram-actions";
import { pausedChats } from "@/lib/telegram-bot";
import { linkedUsers, telegramGroups } from "@/lib/telegram-deps";

type Props = { params: Promise<{ offeringSlug: string }>; searchParams?: Promise<{ webhook?: string }> };

export const metadata: Metadata = { title: "Telegram · Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex gap-2">
      <span aria-hidden className={ok ? "text-emerald-600" : "text-amber-600"}>
        {ok ? "✓" : "•"}
      </span>
      <span>{children}</span>
    </li>
  );
}

/** Owners only: the offering's Telegram group (#97), setup status, who joined, who hasn't. */
export default async function AdminTelegramPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  const email = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(email, offeringSlug)) forbidden();
  // The bot is platform-wide: only owners of all offerings may re-point its webhook (#118).
  const canConnectBot = canAdminConnectTelegramBot(email, offeringSlug);
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();
  const webhookResult = (await searchParams)?.webhook;
  const config = telegramConfig();
  const chatId = offering.telegram?.chatId;

  // Mirror the bot's pause. Do not look up or disclose a potentially unrelated
  // customer's chat title, membership or other offering identifiers.
  const groups = chatId ? telegramGroups() : [];
  if (chatId && pausedChats(groups).has(chatId)) {
    return (
      <main>
        <Link href={`/admin/offerings/${offeringSlug}`}>{offering.title}</Link>
        <h1 className="mt-2 text-2xl font-semibold">Telegram group paused</h1>
        <p className="mt-3 max-w-3xl text-sm">
          There is a conflict about this Telegram group: multiple offerings reference it, or it is assigned to another customer.
          The bot has paused invitations, approvals and removals. Ask the platform owner to verify the group and correct the
          chat ID in <code>offering.yaml</code>, or the <code>telegramChats</code> lists in <code>config/sources.yaml</code>.
        </p>
      </main>
    );
  }
  // Not paused, so either assigned to this offering's customer or to nobody yet (#116).
  const assigned = Boolean(groups.find((g) => g.slug === offeringSlug)?.chatOwner);

  let webhookOk = false;
  let botRights: { admin: boolean; invite: boolean; restrict: boolean } | null = null;
  let groupTitle: string | undefined;
  let apiError: string | undefined;
  if (config) {
    const api = new TelegramApi(config.token);
    try {
      const info = (await api.call("getWebhookInfo", {})) as { url?: string };
      webhookOk = info.url === `${PLATFORM_URL}/api/telegram/webhook`;
      if (chatId) {
        const me = (await api.call("getMe", {})) as { id: number };
        const chat = (await api.call("getChat", { chat_id: chatId })) as { title?: string };
        groupTitle = chat.title;
        const member = (await api.call("getChatMember", { chat_id: chatId, user_id: me.id })) as { status?: string; can_invite_users?: boolean; can_restrict_members?: boolean };
        botRights = { admin: member.status === "administrator", invite: Boolean(member.can_invite_users), restrict: Boolean(member.can_restrict_members) };
      }
    } catch (e) {
      apiError = e instanceof Error ? e.message.slice(0, 200) : "Telegram didn't answer";
    }
  }

  const today = todayUtc();
  const students = loadStudentsForCustomer(customer);
  const withAccess = [...new Set(students.students.filter((s) => studentAllowsOffering(students, s.email, offeringSlug, today)).map((s) => normalizeEmail(s.email)))].sort();
  let linked: Awaited<ReturnType<typeof linkedUsers>> = [];
  let listError = false;
  if (config && chatId) {
    try {
      linked = await linkedUsers();
    } catch {
      listError = true;
    }
  }
  const inGroup = chatId ? linked.filter((u) => u.telegram?.chats?.[chatId] === offeringSlug) : [];
  // Names from the accounts of this group's people only: the list spans every customer.
  const names = loadPersonNames(customer, inGroup.flatMap((u) => (u.email && u.name ? [{ email: u.email, name: u.name }] : [])));
  const joined = new Set(inGroup.map((u) => u.email).filter(Boolean));
  const linkedEmails = new Set(linked.map((u) => u.email).filter(Boolean));
  const notJoined = withAccess.filter((e) => !joined.has(e));

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Telegram
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Telegram group</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Only people with access to this course can join: students press <strong>Join the Telegram group</strong> on the course page, the bot checks
        their enrollment and sends a personal invite link, and approves the join request only from that Telegram account. Anyone who loses
        access (refund, end date, household member removed) is removed by a daily job. See <code>docs/telegram.md</code>.
      </p>

      <section className="mt-6 rounded-xl border border-zinc-200 bg-white p-5 text-sm">
        <h2 className="font-semibold text-zinc-900">Setup</h2>
        <ul className="mt-3 space-y-1">
          <Check ok={Boolean(config)}>
            Bot configured in Vercel (<code>TELEGRAM_BOT_TOKEN</code>, <code>TELEGRAM_BOT_USERNAME</code>, <code>TELEGRAM_WEBHOOK_SECRET</code>)
          </Check>
          <Check ok={webhookOk}>
            Webhook points at this platform
            {config && canConnectBot ? (
              <form action={connectTelegramWebhookAction} className="ml-2 inline">
                <input type="hidden" name="offering" value={offeringSlug} />
                <button type="submit" className="rounded border border-zinc-300 px-2 py-0.5 text-xs">
                  {webhookOk ? "Reconnect" : "Connect the bot"}
                </button>
              </form>
            ) : config && !webhookOk ? (
              <span className="ml-2 text-zinc-500">— an owner of all offerings can connect it.</span>
            ) : null}
            {webhookResult === "ok" ? <span className="ml-2 text-emerald-700">Connected.</span> : webhookResult ? <span className="ml-2 text-amber-700">Didn&apos;t work; check the token.</span> : null}
          </Check>
          <Check ok={Boolean(chatId)}>
            Group in offering.yaml: <code>telegram: {"{"} chatId: … {"}"}</code>
            {chatId ? ` (${chatId}${groupTitle ? `, “${groupTitle}”` : ""})` : " — add the bot to the group as an admin; it posts the id there."}
          </Check>
          {chatId ? (
            <Check ok={assigned}>
              Group assigned to this customer: <code>telegramChats</code> in <code>config/sources.yaml</code>
              {assigned ? "" : " — not assigned yet. The group works as before; ask the platform owner to add its id."}
            </Check>
          ) : null}
          {chatId && config ? (
            <Check ok={Boolean(botRights?.admin && botRights.invite && botRights.restrict)}>
              Bot is an admin of the group with “Invite users” and “Ban users”
              {botRights && !botRights.admin ? " — it isn't an admin yet" : ""}
            </Check>
          ) : null}
          <Check ok={Boolean(config?.ownerChatId)}>
            Owner notes in Telegram (<code>TELEGRAM_OWNER_CHAT_ID</code>, optional; otherwise they go to the alert channels)
          </Check>
        </ul>
        {apiError ? <p className="mt-3 text-amber-800">Telegram: {apiError}</p> : null}
        <p className="mt-3 text-zinc-600">The bot&apos;s invite links ask for approval, so it lets in only the student each link was made for. Don&apos;t share the group&apos;s own invite link: revoke it in the group&apos;s Invite Links. (“Approve new members” only exists for public groups.)</p>
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-semibold text-zinc-900">In the group ({inGroup.length})</h2>
        {listError ? <p className="mt-2 text-sm text-amber-800">Couldn&apos;t list users from Clerk.</p> : null}
        {inGroup.length ? (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-telegram-members>
            {inGroup.map((u) => (
              <li key={u.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                <span className="text-zinc-900">{u.telegram?.username ? `@${u.telegram.username}` : `id ${u.telegram?.id}`}</span>
                {u.email ? <Person email={u.email} names={names} className="text-zinc-600" /> : <span className="text-zinc-600">no email</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-zinc-600">Nobody has joined through the bot yet.</p>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-semibold text-zinc-900">Have access, not in the group ({notJoined.length})</h2>
        {notJoined.length ? (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-telegram-not-joined>
            {notJoined.map((e) => (
              <li key={e} className="flex justify-between gap-2 px-3 py-2">
                <Person email={e} names={names} className="text-zinc-900" />
                <span className="text-zinc-500">{linkedEmails.has(e) ? "Telegram linked, not joined" : "not linked"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-zinc-600">Everyone with access is in the group.</p>
        )}
      </section>
    </main>
  );
}
