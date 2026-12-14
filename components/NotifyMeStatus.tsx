"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Say } from "@/components/Say";

const TEXT_RU: Record<string, { text: string; className: string }> = {
  ok: { text: "Спасибо! Напишем, когда объявим следующий поток.", className: "text-emerald-800" },
  invalid: { text: "Похоже, в адресе ошибка. Проверьте его и попробуйте ещё раз.", className: "text-red-700" },
  inactive: {
    text: "Этот адрес раньше отписался от наших писем, поэтому отсюда его не вернуть. Напишите нам, и мы восстановим подписку.",
    className: "text-amber-800",
  },
  error: { text: "Не получилось сохранить. Попробуйте позже.", className: "text-red-700" },
};

const TEXT: Record<string, { text: string; className: string }> = {
  ok: { text: "Thank you! We'll email you when the next class is announced.", className: "text-emerald-800" },
  invalid: { text: "That email address doesn't look right. Please check it and try again.", className: "text-red-700" },
  inactive: {
    text: "This email unsubscribed from our emails earlier, so we can't add it back from here. Write to us and we'll restore it.",
    className: "text-amber-800",
  },
  error: { text: "Sorry, we couldn't save that right now. Please try again later.", className: "text-red-700" },
};

/** The result of the last "Notify me" submit (?subscribed=ok|invalid|error), read in the browser. */
export function NotifyMeStatus({ lang = "en" }: { lang?: "en" | "ru" }) {
  // Suspense: on a page served from the CDN cache (app/s-anon) the query is read in the browser only.
  return (
    <Suspense fallback={null}>
      <NotifyMeStatusText lang={lang} />
    </Suspense>
  );
}

function NotifyMeStatusText({ lang }: { lang: "en" | "ru" }) {
  const state = useSearchParams()?.get("subscribed");
  const t = state && Object.hasOwn(TEXT, state) ? TEXT[state] : undefined;
  const ru = state && Object.hasOwn(TEXT_RU, state) ? TEXT_RU[state] : undefined;
  return t ? (
    <p role="status" className={`mt-2 text-sm ${t.className}`} data-subscribed={state}>
      <Say lang={lang} ru={ru?.text ?? t.text} en={t.text} />
    </p>
  ) : null;
}
