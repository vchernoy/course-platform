import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Person } from "@/components/admin/Person";

describe("Person", () => {
  it("shows the known name before the email, and only the email otherwise", () => {
    const names = new Map([["ann@mail.net", "Ann Lee"]]);
    expect(renderToStaticMarkup(<Person email="Ann@Mail.net" names={names} className="x" />)).toBe(
      '<span class="x"><span data-person-name="true">Ann Lee</span> <span class="text-zinc-500">·</span> Ann@Mail.net</span>',
    );
    expect(renderToStaticMarkup(<Person email="kim@mail.net" names={names} />)).toBe("<span>kim@mail.net</span>");
  });
});
