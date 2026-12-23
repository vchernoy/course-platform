/**
 * "Join the Telegram group" (#97), on the course page and the Help page. Shown only when
 * hasTelegramGroup (lib/student-blocks.ts); the route checks access again on click.
 */
export function TelegramJoin({ offering }: { offering: string }) {
  return (
    <>
      <p className="mt-2 text-sm text-zinc-600">
        Questions and discussion happen in the course&apos;s private Telegram group. Only students can join: the button opens our bot, which
        checks your enrollment and sends you a personal invite link.
      </p>
      <a
        href={`/offerings/${offering}/telegram`}
        className="mt-3 inline-flex rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700"
        data-telegram-join
      >
        Join the Telegram group
      </a>
    </>
  );
}
