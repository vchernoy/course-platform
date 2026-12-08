import type { ContactState } from "@/lib/contact-shared";

/** The contact form's own words, in the page's language (lib/sites.ts sitePageLanguage). */
export const CONTACT_WORDS = {
  en: {
    title: "Write to us",
    text: "Have a question about the course? Write to us and we'll reply by email.",
    name: "Your name (optional)",
    email: "Your email",
    message: "Your question",
    button: "Send",
    sending: "Sending…",
    replyTo: "We'll reply to",
    signInLink: "Sign in",
    signInRest: "to write to us.",
    sentTitle: "Message sent",
    sentText: "Thanks! The course team got your message.",
    sentReplyTo: "We'll reply to",
    sentReplyByEmail: "We'll reply by email.",
    yourMessage: "Your message",
    writeAnother: "Write another",
  },
  ru: {
    title: "Напишите нам",
    text: "Остались вопросы о курсе? Напишите, и мы ответим на ваш email.",
    name: "Ваше имя (необязательно)",
    email: "Ваш email",
    message: "Ваш вопрос",
    button: "Отправить",
    sending: "Отправляем…",
    replyTo: "Ответим на",
    signInLink: "Войдите",
    signInRest: ", чтобы написать нам.",
    sentTitle: "Сообщение отправлено",
    sentText: "Спасибо! Команда курса получила ваше сообщение.",
    sentReplyTo: "Ответим на",
    sentReplyByEmail: "Мы ответим по email.",
    yourMessage: "Ваше сообщение",
    writeAnother: "Написать ещё",
  },
} as const;

/** What a visitor sees after a submit. */
export const CONTACT_STATE_TEXT: Record<"en" | "ru", Record<ContactState, string>> = {
  en: {
    ok: "Thanks! We'll reply to your email.",
    invalid: "Please check your email address and try again.",
    empty: "Please write your question.",
    long: "That's too long: up to 4,000 characters for the question and 100 for the name.",
    links: "Please remove the links from your message; the form doesn't accept them.",
    limit: "You've reached today's limit of messages. Please try again tomorrow.",
    signin: "Please sign in to write to us.",
    unavailable: "This form isn't available right now.",
    error: "Sorry, we couldn't send your message. Please try again later.",
  },
  ru: {
    ok: "Спасибо! Мы ответим на ваш email.",
    invalid: "Проверьте адрес email и попробуйте ещё раз.",
    empty: "Напишите, пожалуйста, ваш вопрос.",
    long: "Слишком длинно: вопрос — до 4000 символов, имя — до 100.",
    links: "Уберите, пожалуйста, ссылки из сообщения: форма их не принимает.",
    limit: "На сегодня сообщений достаточно. Попробуйте завтра.",
    signin: "Войдите, чтобы написать нам.",
    unavailable: "Эта форма сейчас недоступна.",
    error: "Не удалось отправить сообщение. Попробуйте позже.",
  },
};
