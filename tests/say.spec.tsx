import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessengerLink } from "@/components/MessengerLink";
import { Say } from "@/components/Say";

describe("form words follow the English switch on Russian pages", () => {
  it("a Russian page carries both languages; an English page only English", () => {
    const ru = renderToStaticMarkup(<Say lang="ru" ru="Сообщить мне" en="Notify me" />);
    expect(ru).toBe('<span class="ap-ru">Сообщить мне</span><span class="ap-en" lang="en">Notify me</span>');
    expect(renderToStaticMarkup(<Say lang="en" ru="Сообщить мне" en="Notify me" />)).toBe("Notify me");
  });

  it("the Messenger line has its English words too", () => {
    const html = renderToStaticMarkup(<MessengerLink href="https://m.me/Page" lang="ru" />);
    expect(html).toContain("Напишите нам в Facebook Messenger");
    expect(html).toContain('<span class="ap-en" lang="en">Message us on Facebook Messenger</span>');
  });
});
