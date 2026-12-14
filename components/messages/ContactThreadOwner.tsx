import Link from "next/link";
import { FocusPanel } from "@/components/FocusPanel";
import { Linkified } from "@/components/Linkified";
import { MESSAGE_REPLY_TEXT, MESSAGE_WORDS } from "@/components/messages/words";
import type { MyThread } from "@/lib/my-messages";
import { MAX_MESSAGE } from "@/lib/questions";
import type { StudentReplyState } from "@/lib/reply-actions";

const when = (iso: string, lang: "en" | "ru") =>
  new Date(iso).toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) + " UTC";

/**
 * One contact-form conversation for its owner (#266): their messages on the right, the course team's
 * on the left (never which admin), and a reply box while it isn't closed. Anchor id="m-<site>-<id>".
 */
export function ContactThreadOwner({
  thread: { message: m, replies },
  lang,
  siteTitle,
  pageHref,
  action,
  result,
}: {
  thread: MyThread;
  lang: "en" | "ru";
  siteTitle: string;
  pageHref: string;
  action: (formData: FormData) => Promise<void>;
  result?: StudentReplyState;
}) {
  const w = MESSAGE_WORDS[lang];
  const field = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-400/30";
  return (
    <li id={`m-${m.site}-${m.id}`} lang={lang} className="scroll-mt-20 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm" data-contact-thread={m.status}>
      <p className="text-xs text-zinc-500">
        <Link href={pageHref} className="underline underline-offset-2">
          {siteTitle}
        </Link>{" "}
        · <span className="font-medium text-zinc-700">{w.status[m.status]}</span>
      </p>
      {m.verified ? null : (
        <p className="mt-1 text-xs text-zinc-500" data-unverified>
          {w.unverified}
        </p>
      )}
      <ol className="mt-3 space-y-3" aria-label={lang === "ru" ? "Переписка" : "Conversation"}>
        <Bubble mine who={w.you} at={m.at} text={m.message} lang={lang} />
        {replies.map((r) => (
          <Bubble key={r.id} mine={r.from === "student"} who={r.from === "student" ? w.you : w.team} at={r.at} text={r.message} links={r.from === "team"} byEmail={r.via === "email" ? w.byEmail : undefined} lang={lang} />
        ))}
      </ol>
      {result ? (
        <FocusPanel
          role={result === "ok" ? "status" : "alert"}
          data-replied={result}
          className={`mt-3 rounded-lg border px-3 py-2 text-sm font-medium ${result === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-800"}`}
        >
          {result === "ok" ? "✓ " : ""}
          {MESSAGE_REPLY_TEXT[lang][result]}
        </FocusPanel>
      ) : null}
      {m.status === "closed" ? (
        <p className="mt-3 text-xs text-zinc-500">{w.closed}</p>
      ) : (
        <form action={action} className="mt-3" data-owner-reply>
          <input type="hidden" name="site" value={m.site} />
          <input type="hidden" name="id" value={m.id} />
          <label className="block text-xs font-medium text-zinc-700">
            {w.reply}
            <textarea name="message" required maxLength={MAX_MESSAGE} rows={3} className={field} />
          </label>
          <button type="submit" className="mt-2 inline-flex min-h-10 items-center justify-center rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800">
            {w.send}
          </button>
        </form>
      )}
    </li>
  );
}

function Bubble({ mine, who, at, text, links, byEmail, lang }: { mine: boolean; who: string; at: string; text: string; links?: boolean; byEmail?: string; lang: "en" | "ru" }) {
  return (
    <li className={`flex ${mine ? "justify-end" : "justify-start"}`} data-from={mine ? "visitor" : "team"}>
      <div className={`max-w-[85%] rounded-2xl px-4 py-2 shadow-sm ${mine ? "rounded-br-sm bg-sky-100 text-zinc-900" : "rounded-bl-sm border border-zinc-200 bg-white text-zinc-900"}`}>
        <p className="text-xs text-zinc-500">
          <span className="font-medium text-zinc-700">{who}</span> · <time dateTime={at}>{when(at, lang)}</time>
          {byEmail ? (
            <span className="ml-1 rounded bg-zinc-100 px-1 text-[10px] uppercase tracking-wide text-zinc-500" data-via="email">
              {byEmail}
            </span>
          ) : null}
        </p>
        <p className="mt-1 whitespace-pre-wrap break-words">{links ? <Linkified text={text} /> : text}</p>
      </div>
    </li>
  );
}
