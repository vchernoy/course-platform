import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { ContactMessageList } from "@/components/admin/ContactMessageList";
import { isReplyState } from "@/components/admin/ReplyThread";
import { canAdminMutateSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfSite } from "@/lib/content-roots";
import { liveStore } from "@/lib/live-store";
import { isQuestionId, QUESTION_STATUSES, type QuestionStatus } from "@/lib/questions";
import { loadSite } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { contactMessagesNow, contactRepliesNow } from "@/lib/threads";

type Props = { params: Promise<{ siteSlug: string }>; searchParams: Promise<{ status?: string; show?: string; reply?: string; to?: string }> };

export const metadata: Metadata = { title: "Messages · Admin", robots: { index: false, follow: false } };

/** Owners and editors of a site: visitors' messages from its contact forms (`<ContactForm />`), newest first. */
export default async function AdminSiteMessagesPage({ params, searchParams }: Props) {
  const { siteSlug } = await params;
  if (!isSafeSlug(siteSlug)) notFound();
  if (!canAdminMutateSite(await getCurrentUserEmail(), siteSlug)) forbidden();
  let site;
  try {
    site = loadSite(siteSlug);
  } catch {
    notFound();
  }
  const customer = customerOfSite(siteSlug);
  if (!customer) notFound();
  const sp = await searchParams;
  const live = liveStore();
  const all = await contactMessagesNow(customer, { site: siteSlug }, live);
  const showAll = sp.show === "all";
  // The message just answered or marked stays in view, even when it's no longer new.
  const to = isQuestionId(sp.to) ? sp.to : undefined;
  const replyState = isReplyState(sp.reply) ? sp.reply : undefined;
  const shown = showAll ? all : all.filter((m) => m.status === "new" || m.id === to);
  const replies = await contactRepliesNow(customer, [siteSlug], live);
  const counts = Object.fromEntries(QUESTION_STATUSES.map((s) => [s, all.filter((m) => m.status === s).length])) as Record<QuestionStatus, number>;

  return (
    <main>
      <nav className="text-sm text-zinc-600">
        <Link href="/admin/sites" className="hover:text-zinc-900">
          Sites
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <Link href={`/admin/sites/${siteSlug}`} className="hover:text-zinc-900">
          {site.title}
        </Link>
        <span className="mx-2 text-zinc-400">/</span>
        <span className="text-zinc-900">Messages</span>
      </nav>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-900">Messages</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        From the &quot;Write to us&quot; forms on this site&apos;s pages. Each one is also emailed to the team. Answer with <strong>Send reply</strong> under a message: the
        reply is emailed to the visitor&apos;s address (they may have no account) and kept here. Messages about a course also show on that course&apos;s Questions page. Stored in the
        private users source (<code>config/contact/</code>, <code>config/contact-replies/</code>)
        {live ? "; new messages, replies and status changes show here at once." : "; new messages, replies and status changes appear after the next deploy, about 15 minutes."}
      </p>
      {sp.status === "saved" ? (
        <p role="status" className="mt-3 text-sm text-emerald-800">
          {live ? "Saved." : "Saved. It shows here after the next deploy."}
        </p>
      ) : sp.status === "error" ? (
        <p role="alert" className="mt-3 text-sm text-red-700">
          Couldn&apos;t save that. Please try again.
        </p>
      ) : null}
      <p className="mt-4 text-sm text-zinc-700">
        {counts.new} new · {counts.answered} answered · {counts.closed} closed ·{" "}
        {showAll ? (
          <Link href={`/admin/sites/${siteSlug}/messages`} className="underline underline-offset-2">
            Show new only
          </Link>
        ) : (
          <Link href={`/admin/sites/${siteSlug}/messages?show=all`} className="underline underline-offset-2">
            Show all
          </Link>
        )}
      </p>
      {shown.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">{showAll ? "No messages yet." : "No new messages."}</p>
      ) : (
        <ContactMessageList messages={shown} replies={replies} result={to && replyState ? { to, state: replyState } : undefined} />
      )}
    </main>
  );
}
