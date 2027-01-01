/** Which of the ways of keeping inputs a calculator gets. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startDocuments } from "../components/mdx/active-document/start-documents";
import { FakePage } from "./fake-page";

const started = vi.hoisted(() => [] as string[]);
const start = vi.hoisted(() => (way: string) => () => {
  started.push(way);
  return () => {};
});
vi.mock("../components/mdx/active-document/local-opt-in", () => ({ startLocalOptIn: start("may ask to remember") }));
vi.mock("../components/mdx/active-document/memory-only", () => ({ startMemoryOnly: start("memory only") }));
vi.mock("../components/mdx/active-document/session", () => ({ startPlain: start("plain") }));
vi.mock("../components/mdx/active-document/remembered-block", () => ({ startRememberedBlock: () => [start("remembered")()] }));

let page: FakePage;
beforeEach(() => {
  page = new FakePage();
  started.length = 0;
  vi.stubGlobal("document", page.document);
});
afterEach(() => { vi.unstubAllGlobals(); });

const ways = (block: HTMLElement, options: Partial<Parameters<typeof startDocuments>[1]>) => {
  const cleanups = startDocuments(block, { remembering: false, memoryOnly: false, localOptIn: false, carryOver: false, ...options });
  expect(cleanups).toHaveLength(started.length);
  return started;
};

it("a sensitive calculator offers to remember its inputs only if the author asked for that", () => {
  expect(ways(page.block("tax"), { memoryOnly: true, localOptIn: true, scenario: "tax" })).toEqual(["may ask to remember"]);
  started.length = 0;
  expect(ways(page.block("will"), { memoryOnly: true, localOptIn: false, scenario: "will" })).toEqual(["memory only"]);
});

it("a sensitive calculator without an ID of its own stays in memory", () => {
  const options = { memoryOnly: true, localOptIn: true };
  expect(ways(page.block(), options)).toEqual(["memory only"]);
  started.length = 0;
  expect(ways(page.block("two", 2), { ...options, scenario: "two" })).toEqual(["memory only", "memory only"]);
  started.length = 0;
  const first = page.block("same");
  page.block("same");
  expect(ways(first, { ...options, scenario: "same" })).toEqual(["memory only"]);
});

it("only a block that remembers inputs reads or writes ordinary saved values", () => {
  expect(ways(page.block("plan"), { remembering: true, scenario: "plan" })).toEqual(["remembered"]);
  started.length = 0;
  expect(ways(page.block("draft"), { scenario: "draft", localOptIn: true })).toEqual(["plain"]);
});
