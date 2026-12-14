import type { StudentReplyState } from "@/lib/reply-actions";

/** "Your messages" (#266) in the language of the page the message was sent from. */
export const MESSAGE_WORDS = {
  en: {
    title: "Your messages",
    intro: "Messages you sent through the “Write to us” forms on course sites, and the course team's replies. Replies also come by email.",
    none: "No messages yet. When you write to a course team through a site's form, the conversation shows here.",
    you: "You",
    team: "Course team",
    byEmail: "by email",
    from: "From",
    unverified: "Sent without signing in, so this address wasn't confirmed at the time.",
    reply: "Reply",
    send: "Send reply",
    closed: "This conversation is closed. To follow up, write through the site's form again.",
    status: { new: "Waiting for a reply", answered: "Answered", closed: "Closed" },
    later: "A new message or reply shows here within about 15 minutes.",
    back: "Dashboard",
  },
  ru: {
    title: "Мои сообщения",
    intro: "Сообщения, которые вы отправили через форму «Напишите нам» на сайтах курсов, и ответы команды курса. Ответы приходят и на email.",
    none: "Сообщений пока нет. Когда вы напишете команде курса через форму на сайте, переписка появится здесь.",
    you: "Вы",
    team: "Команда курса",
    byEmail: "по email",
    from: "Страница",
    unverified: "Отправлено без входа в аккаунт, поэтому адрес тогда не был подтверждён.",
    reply: "Ответ",
    send: "Отправить",
    closed: "Переписка закрыта. Чтобы продолжить, напишите ещё раз через форму на сайте.",
    status: { new: "Ждёт ответа", answered: "Есть ответ", closed: "Закрыто" },
    later: "Новое сообщение или ответ появится здесь примерно через 15 минут.",
    back: "Главная",
  },
} as const;

export const MESSAGE_REPLY_TEXT: Record<"en" | "ru", Record<StudentReplyState, string>> = {
  en: {
    ok: "Reply sent. The course team got it by email.",
    empty: "Please write your reply.",
    long: "That's too long: please keep it under 4,000 characters.",
    links: "Please leave links out (they get caught by spam filters).",
    limit: "You've reached today's limit of messages. Please try again tomorrow.",
    closed: "This conversation is closed.",
    missing: "We couldn't find that conversation.",
    unavailable: "Replies can't be sent from here right now. Please reply to the email instead.",
    error: "Something went wrong and your reply wasn't sent. Please try again in a minute.",
  },
  ru: {
    ok: "Ответ отправлен. Команда курса получила его по email.",
    empty: "Напишите, пожалуйста, ответ.",
    long: "Слишком длинно: до 4000 символов.",
    links: "Уберите, пожалуйста, ссылки: их блокируют спам-фильтры.",
    limit: "На сегодня лимит сообщений исчерпан. Попробуйте завтра.",
    closed: "Эта переписка закрыта.",
    missing: "Не нашли эту переписку.",
    unavailable: "Сейчас отсюда нельзя ответить. Ответьте, пожалуйста, на письмо.",
    error: "Что-то пошло не так, ответ не отправлен. Попробуйте через минуту.",
  },
};
