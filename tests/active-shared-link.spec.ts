import { describe, expect, it } from "vitest";
import { isAmbiguous, isKnown, linksTo, shareBlock, type PageIds } from "../components/mdx/active-document/shared-link";
import type { Scenario } from "../lib/active-scenario";

const A = "a".repeat(32), B = "b".repeat(32), article = "d".repeat(32);
const page = (blocks: { revision?: string; scenario?: string }[], memory: { revision?: string; scenario?: string }[] = []): PageIds => ({
  scenarios: [...blocks, ...memory].map(block => block.scenario),
  linkable: blocks,
  memoryRevisions: memory.map(block => block.revision),
});
const named = (scenario: string, revision = A): Scenario => ({ revision, values: new Map(), target: { scenario, article } });
const unnamed = (revision: string): Scenario => ({ revision, values: new Map() });
const share = { path: "/s/blog/fees", language: "en", article } as const;

describe("which calculator a shared link is for", () => {
  it("a link with an ID follows the ID, also when the calculator has changed, and nothing else", () => {
    expect(linksTo(named("fees"), { scenario: "fees", revision: B })).toBe(true);
    expect(linksTo(named("fees"), { scenario: "loan", revision: A })).toBe(false);
    expect(linksTo(named("fees"), { revision: A })).toBe(false);
  });
  it("an old link without an ID needs the exact revision, also of a calculator that has an ID now", () => {
    expect(linksTo(unnamed(A), { scenario: "fees", revision: A })).toBe(true);
    expect(linksTo(unnamed(A), { revision: B })).toBe(false);
  });
  it("is known only while it can mean a single calculator", () => {
    const blocks = [{ scenario: "fees", revision: A }, { scenario: "loan", revision: B }];
    expect(isKnown(named("fees"), page(blocks))).toBe(true);
    expect(isKnown(unnamed(B), page(blocks))).toBe(true);
    expect(isKnown(named("other"), page(blocks))).toBe(false);
    expect(isKnown(unnamed("c".repeat(32)), page(blocks))).toBe(false);
    expect(isKnown(named("fees"), page([...blocks, { scenario: "fees", revision: B }]))).toBe(false);
    expect(isKnown(unnamed(B), page([...blocks, { revision: B }]))).toBe(false);
  });
  it("never lands beside a memory-only calculator with the same revision, unless it has an ID", () => {
    const beside = page([{ scenario: "fees", revision: A }], [{ scenario: "tax", revision: A }]);
    expect(isKnown(unnamed(A), beside)).toBe(false);
    expect(isKnown(named("fees"), beside)).toBe(true);
    // A memory-only calculator takes no link itself.
    expect(isKnown(named("tax"), beside)).toBe(false);
  });
});

describe("which calculators save and offer links", () => {
  it("an ID that occurs twice, or a block with several calculators, is ambiguous", () => {
    expect(isAmbiguous({ scenario: "fees" }, 1, page([{ scenario: "fees" }]))).toBe(false);
    expect(isAmbiguous({ scenario: "fees" }, 2, page([{ scenario: "fees" }]))).toBe(true);
    expect(isAmbiguous({ scenario: "fees" }, 0, page([{ scenario: "fees" }]))).toBe(true);
    expect(isAmbiguous({ scenario: "fees" }, 1, page([{ scenario: "fees" }, { scenario: "fees" }]))).toBe(true);
    expect(isAmbiguous({ scenario: "fees" }, 1, page([{ scenario: "fees" }], [{ scenario: "fees" }]))).toBe(true);
    // Without an ID the position tells them apart.
    expect(isAmbiguous({}, 2, page([{}, {}]))).toBe(false);
  });

  it("offers a link that its receiver will accept", () => {
    const blocks = [{ scenario: "fees", revision: A }, { revision: B }];
    expect(shareBlock(share, blocks[0]!, 1, page(blocks))).toEqual({ ...share, revision: A, scenario: "fees" });
    expect(shareBlock(share, blocks[1]!, 1, page(blocks))).toEqual({ ...share, revision: B, scenario: undefined });
  });

  it("offers none on a page without sharing, without a revision, or for several calculators in one block", () => {
    const blocks = [{ revision: A }];
    expect(shareBlock(undefined, blocks[0]!, 1, page(blocks))).toBeUndefined();
    expect(shareBlock(share, {}, 1, page(blocks))).toBeUndefined();
    expect(shareBlock(share, blocks[0]!, 2, page(blocks))).toBeUndefined();
  });

  it("offers none that would be refused", () => {
    const memory = [{ scenario: "tax", revision: A }];
    expect(shareBlock(share, { revision: A }, 1, page([{ revision: A }, { revision: A }]))).toBeUndefined();
    expect(shareBlock(share, { revision: A }, 1, page([{ revision: A }], memory))).toBeUndefined();
    expect(shareBlock(share, { revision: A, scenario: "fees" }, 1, page([{ revision: A, scenario: "fees" }], memory))).toBeDefined();
    expect(shareBlock(share, { revision: A, scenario: "tax" }, 1, page([{ revision: A, scenario: "tax" }], memory))).toBeUndefined();
  });
});
