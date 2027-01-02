import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetButton } from "../components/mdx/active-document/reset-button";
import { FakePage } from "./fake-page";

beforeEach(() => { vi.stubGlobal("document", new FakePage().document); });
afterEach(() => { vi.unstubAllGlobals(); });

it("is in the page's language, English without one, and always has its mark", () => {
  for (const [language, label] of [["en", "Reset values"], ["ru", "Сбросить значения"], [undefined, "Reset values"]] as const) {
    const reset = resetButton(language);
    expect(reset.textContent).toBe(label);
    expect(reset.hasAttribute("data-active-reset")).toBe(true);
  }
});
