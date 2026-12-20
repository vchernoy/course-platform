import assert from "node:assert/strict";
import { beforeEach, describe, it } from "vitest";
import { ACTIVE_HTML_MAX_BYTES, clearActiveRenderCache, renderActiveSource, renderActiveWithDataset } from "../lib/active-render";

const doc = (n: number) => `\`\`\`calc\ninput x = ${n} in 0..100\n\`\`\`\n\nValue: :value[x]\n`;

describe("ActiveMD rendering on the server", () => {
  beforeEach(() => clearActiveRenderCache());

  it("renders the same source once and reuses the result", () => {
    const a = renderActiveSource(doc(1));
    assert.equal(a.ok, true);
    assert.equal(renderActiveSource(doc(1)), a, "the cached result");
    const b = renderActiveSource(doc(2));
    assert.notEqual(b, a);
    assert.ok(a.ok && b.ok && a.html !== b.html);
  });

  it("errors are cached too; results are frozen; an oversized source is refused", () => {
    const bad = renderActiveSource("```calc\nx = \n```\n");
    assert.equal(bad.ok, false);
    assert.equal(renderActiveSource("```calc\nx = \n```\n"), bad);
    assert.ok(Object.isFrozen(bad) && Object.isFrozen(bad.messages));
    assert.equal(renderActiveSource("x".repeat(128 * 1024 + 1)).ok, false);
  });

  it("a document that renders to too much HTML is shown as an error", () => {
    // Many full grids: every cell is an element. Past the limit the page shows an error, not megabytes.
    let source = "```calc\nf = 1\n```\n\n";
    for (let i = 0; i < 240; i++) source += `::grid[G${i}]{total=400 filled=f}\n\n`;
    const r = renderActiveSource(source);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /too much HTML|grid cells/);
    assert.ok(ACTIVE_HTML_MAX_BYTES >= 1024 * 1024);
  });

  it("keeps at most 200 documents", () => {
    const first = renderActiveSource(doc(0));
    for (let i = 1; i <= 200; i++) renderActiveSource(doc(i % 100) + `<!-- ${i} -->`);
    assert.notEqual(renderActiveSource(doc(0)), first, "the oldest was dropped and rendered again");
  });
});

describe("public dataset snapshots", () => {
  const source = "```calc\ninput units = 2\ntotal = units * market.prices[0]\n```\n\n:value[total]";
  beforeEach(() => clearActiveRenderCache());

  it("keys results by the actual snapshot and document, including errors", () => {
    const plain = renderActiveSource(source);
    assert.ok(!plain.ok);
    const data = { prices: [17] };
    const first = renderActiveWithDataset(source, "market", data);
    assert.ok(first.ok);
    assert.match(first.html, />34<\/output>/);
    assert.match(first.html, /data-active-calc/);
    assert.equal(renderActiveWithDataset(source, "market", { prices: [17] }), first);
    data.prices[0] = 21;
    const next = renderActiveWithDataset(source, "market", data);
    assert.ok(next.ok);
    assert.match(next.html, />42<\/output>/);
    assert.equal(renderActiveWithDataset(source, "other", data).ok, false);
    assert.equal(renderActiveSource(source), plain);
    assert.notEqual(renderActiveWithDataset(source + "!", "market", data), next);
  });

  it("never falls back to plain rendering for bad data, collisions or excess bytes", () => {
    const text = doc(1);
    assert.ok(renderActiveSource(text).ok);
    for (const bad of [null, { x: Infinity }, { x: [] }, { x: [1, "a"] }]) {
      assert.equal(renderActiveWithDataset(text, "market", bad).ok, false);
    }
    assert.equal(renderActiveWithDataset(text, "x", { prices: [17] }).ok, false);
    const large = text.padEnd(128 * 1024 - 5);
    const result = renderActiveWithDataset(large, "market", { prices: [1] });
    assert.ok(!result.ok);
    assert.match(result.error, /128 KiB/);
  });
});
