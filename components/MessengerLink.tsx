import { Say } from "@/components/Say";

const WORDS = {
  en: { before: "Prefer Messenger?", link: "Message us on Facebook Messenger" },
  ru: { before: "Удобнее в Messenger?", link: "Напишите нам в Facebook Messenger" },
} as const;

/** "Prefer Messenger? Message us there" under a contact form or the Help page (`messenger:` in config). */
export function MessengerLink({ href, lang = "en" }: { href: string | undefined; lang?: "en" | "ru" }) {
  if (!href) return null;
  const w = WORDS[lang];
  const en = WORDS.en;
  return (
    <p className="mt-4 border-t border-zinc-100 pt-3 text-sm text-zinc-700" data-messenger-link>
      <Say lang={lang} ru={w.before} en={en.before} />{" "}
      <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900">
        <Say lang={lang} ru={w.link} en={en.link} />
      </a>
      <span aria-hidden="true"> ↗</span>
    </p>
  );
}
