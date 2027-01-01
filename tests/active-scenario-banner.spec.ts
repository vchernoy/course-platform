/** The ways out of a calculation that came with a link. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scenarioBanner } from "../components/mdx/active-document/scenario-banner";
import { FakePage } from "./fake-page";

const LINK = "#state=2.abc", REVISION = "a".repeat(32);
let page: FakePage;
let address: { hash: string };
const confirm = vi.fn<(question: string) => boolean>();
const save = vi.fn<() => boolean>();
beforeEach(() => {
  page = new FakePage();
  address = { hash: LINK };
  confirm.mockReset();
  save.mockReset();
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("location", address);
  vi.stubGlobal("window", { confirm });
  scenarioBanner({
    incoming: { revision: REVISION, values: new Map() }, share: { path: "/s/blog/plan", language: "en", article: "d".repeat(32), revision: REVISION }, save,
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("replaces the reader's own saved values only after they agree", () => {
  confirm.mockReturnValue(false);
  page.button("Save as my values").click();
  expect(confirm).toHaveBeenCalledExactlyOnceWith("Replace the values saved on this device with the current calculation?");
  expect(save).not.toHaveBeenCalled();
  expect(address.hash).toBe(LINK);

  confirm.mockReturnValue(true);
  save.mockReturnValue(true);
  page.button("Save as my values").click();
  expect(save).toHaveBeenCalledTimes(1);
  expect(address.hash).toBe("");
});

it("keeps the calculation when it can't be saved", () => {
  confirm.mockReturnValue(true);
  save.mockReturnValue(false);
  page.button("Save as my values").click();
  expect(save).toHaveBeenCalledTimes(1);
  expect(address.hash).toBe(LINK);
});

it("goes back to the reader's own values without saving anything", () => {
  page.button("Return to my values").click();
  expect(address.hash).toBe("");
  expect(confirm).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
