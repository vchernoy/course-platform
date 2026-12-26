import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTopicIndex, normalizeTopicLabel, parseTopicAssignment, parseTopicGraph, publicTopicPayload, queryTopics,
  redundantTopics, resolveTopicLabel, TOPIC_LIMITS, type AuthorizedTopicRow,
} from "../lib/topic-taxonomy";
import { parseTopicYaml } from "../lib/site-taxonomy";
import yaml from "yaml";

type Concept = {
  id: string; slug: string; labels: { en: { preferred: string; alternate?: string[]; hidden?: string[] }; ru: { preferred: string; alternate?: string[]; hidden?: string[] } };
  parents?: string[]; related?: string[]; oldSlugs?: string[];
};
const node = (id: string, parents: string[] = []): Concept => ({
  id, slug: id, labels: { en: { preferred: `EN ${id}` }, ru: { preferred: `RU ${id}` } }, parents,
});
const make = (...concepts: Concept[]) => ({ version: 1, concepts });
const sorted = (value: Iterable<string>) => [...value].sort();

describe("site-local taxonomy graph", () => {
  it("uses explicit identity, locale-aware normalized aliases and stable tombstones", () => {
    const a = node("a");
    a.labels = {
      en: { preferred: "Café", alternate: ["401(k)", "T‑bill"], hidden: ["Private alias"] },
      ru: { preferred: "ЁЛКА", alternate: ["Кафе"] },
    };
    const b = node("b");
    b.labels = { en: { preferred: "401k" }, ru: { preferred: "Café" } };
    b.oldSlugs = ["former-b"];
    const graph = parseTopicGraph({ ...make(a, b), retired: [{ id: "old-a", slug: "previous-a", redirectTo: "a", aliases: { en: ["Old café"] } }] });
    assert.deepEqual(resolveTopicLabel(graph, "  CAFE\u0301 ", "en"), { kind: "found", id: "a" });
    assert.deepEqual(resolveTopicLabel(graph, "Café", "ru"), { kind: "found", id: "b" });
    assert.deepEqual(resolveTopicLabel(graph, "Café"), { kind: "ambiguous" });
    assert.deepEqual(resolveTopicLabel(graph, "  T‐bill", "en"), { kind: "found", id: "a" });
    assert.deepEqual(resolveTopicLabel(graph, "401k", "en"), { kind: "found", id: "b" });
    assert.deepEqual(resolveTopicLabel(graph, "401(k)", "en"), { kind: "found", id: "a" });
    assert.deepEqual(resolveTopicLabel(graph, "ёлка", "ru"), { kind: "found", id: "a" });
    assert.deepEqual(resolveTopicLabel(graph, "елка", "ru"), { kind: "unknown" });
    assert.deepEqual(resolveTopicLabel(graph, "old café", "en"), { kind: "found", id: "a" });
    assert.equal(graph.slugs.get("previous-a"), "a");
    assert.equal(graph.slugs.get("former-b"), "b");
    assert.equal(graph.retired.get("old-a"), "a");
    assert.throws(() => parseTopicAssignment(graph, ["old-a"]), /active concept/);
    assert.equal(normalizeTopicLabel("C\u200bafé"), "");
  });

  it("rejects schema errors, labels with controls, ambiguity, graph cycles and conflicting tombstones", () => {
    const a = node("a");
    const collision = { ...node("b"), labels: { en: { preferred: a.labels.en.preferred.toLowerCase() }, ru: { preferred: "other" } } };
    const related = { ...node("b", ["a"]), related: ["a"] };
    const errors: [unknown, RegExp][] = [
      [{ ...make(a), version: 2 }, /version 1/],
      [{ ...make(a), extra: 1 }, /unknown field/],
      [make({ ...a, id: "bad/id" }), /invalid id/],
      [make({ ...a, id: "bad\n" }), /invalid id/],
      [make({ ...a, slug: "bad\u2028" }), /invalid slug/],
      [make({ ...a, labels: { en: { preferred: "missing ru" } } } as Concept), /mapping/],
      [make({ ...a, labels: { en: { preferred: "a\u00adb" }, ru: { preferred: "a" } } }), /plain text/],
      [make({ ...a, labels: { en: { preferred: "a\u0000b" }, ru: { preferred: "a" } } }), /plain text/],
      [make(a, a), /duplicate concept ID/],
      [make(a, { ...node("b"), slug: a.slug }), /duplicate slug/],
      [make(a, collision), /ambiguous/],
      [make(a, node("b", ["missing"])), /parent must be active/],
      [make(node("a", ["b"]), node("b", ["a"])), /cycle/],
      [make(node("a", ["a"])), /cycle/],
      [make(node("b", ["a", "a"]), a), /duplicate entry/],
      [make(a, related), /overlaps ancestry/],
      [make({ ...a, related: ["b"] }, { ...node("b"), related: ["a"] }), /duplicate related/],
      [make({ ...a, related: ["missing"] }), /must be active/],
      [{ ...make(a), retired: [{ id: "a", slug: "other", redirectTo: "a" }] }, /duplicate concept ID/],
      [{ ...make(a), retired: [{ id: "old", slug: "a", redirectTo: "a" }] }, /duplicate slug/],
      [{ ...make(a), retired: [{ id: "old", slug: "old", redirectTo: "missing" }] }, /active concept/],
      [{ ...make(a, node("b")), retired: [{ id: "old", slug: "old", redirectTo: "b", aliases: { en: ["EN a"] } }] }, /ambiguous/],
    ];
    for (const [raw, expected] of errors) assert.throws(() => parseTopicGraph(raw), expected);
  });

  it("rejects duplicate YAML keys, aliases, unused anchors, merges, explicit tags and invalid UTF-8 text controls", () => {
    const graph = make(node("a"));
    assert.equal(parseTopicYaml(yaml.stringify(graph)).concepts.size, 1);
    for (const syntax of [
      "version: 1\nversion: 1\nconcepts: []",
      "version: 1\nconcepts: &a []",
      "version: 1\nconcepts: &a [*a]",
      "version: 1\nconcepts: !!seq []",
      "version: 1\nconcepts: []\n<<: {concepts: []}",
      "version: 1\nconcepts: [" + "[".repeat(25) + "0" + "]".repeat(26),
      "version: 1\n# " + "a".repeat(TOPIC_LIMITS.bytes),
    ]) assert.throws(() => parseTopicYaml(syntax));
  });

  it("honors exact/inclusive, diamond, first-order related, duplicate selection, and retired redirect semantics", () => {
    const graph = parseTopicGraph({
      ...make(node("root"), { ...node("left", ["root"]), related: ["other"] }, node("right", ["root"]),
        node("tip", ["left", "right"]), node("other"), node("empty")),
      retired: [{ id: "old", slug: "old", redirectTo: "tip" }],
    });
    const rows = [{ id: "one", topics: ["tip"] }, { id: "two", topics: ["left"] },
      { id: "three", topics: ["right"] }, { id: "four", topics: ["other"] }, { id: "five", topics: [] }];
    const ix = buildTopicIndex(graph, rows);
    assert.deepEqual(sorted(graph.ancestors.get("tip")!), ["left", "right", "root", "tip"]);
    assert.deepEqual(sorted(graph.related.get("other")!), ["left"]);
    assert.deepEqual(sorted(queryTopics(ix, ["root"], "all")), ["one", "three", "two"]);
    assert.deepEqual(sorted(queryTopics(ix, ["root"], "all", true)), []);
    assert.deepEqual(sorted(queryTopics(ix, ["root", "tip", "tip"], "all")), ["one"]);
    assert.deepEqual(sorted(queryTopics(ix, ["root", "tip"], "any")), ["one", "three", "two"]);
    assert.deepEqual(sorted(queryTopics(ix, ["left", "other"], "any")), ["four", "one", "two"]);
    assert.deepEqual(sorted(queryTopics(ix, ["left", "other"], "all")), []);
    assert.deepEqual(sorted(queryTopics(ix, ["old"], "all")), ["one"]);
    assert.deepEqual(sorted(queryTopics(ix, ["unknown", "tip"], "any")), ["one"]);
    assert.deepEqual(sorted(queryTopics(ix, ["empty", "tip"], "any")), ["one"]);
    assert.deepEqual(sorted(queryTopics(ix, ["unknown", "tip"], "all")), []);
    assert.deepEqual(sorted(queryTopics(ix, ["empty"], "all")), []);
    assert.deepEqual(sorted(queryTopics(ix, [], "all")), sorted(rows.map(r => r.id)));
    assert.deepEqual(sorted(queryTopics(ix, [], "any")), sorted(rows.map(r => r.id)));
    assert.deepEqual(redundantTopics(graph, ["root", "tip"]), ["root"]);
    assert.throws(() => parseTopicAssignment(graph, ["root", "root"]), /duplicate/);
    assert.throws(() => buildTopicIndex(graph, [rows[0]!, rows[0]!]), /duplicate canonical/);
    const payload = publicTopicPayload(ix, "ru");
    assert.equal(payload.concepts.find(c => c.id === "root")!.inclusiveCount, 3);
    assert.equal(payload.concepts.find(c => c.id === "root")!.exactCount, 0);
    assert.match(JSON.stringify(payload), /RU root/);
    assert.doesNotMatch(JSON.stringify(payload), /EN root|"empty"|"old"/);
  });

  it("matches an independent direct-edge traversal across randomized distinct DAGs and queries", () => {
    let seed = 557;
    const rand = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
    for (let trial = 0; trial < 60; trial++) {
      const nodes: Concept[] = [];
      for (let i = 0; i < 30; i++) {
        const parents = i ? [...new Set(Array.from({ length: rand(4) }, () => "n" + rand(i)))] : [];
        nodes.push(node("n" + i, parents));
      }
      const graph = parseTopicGraph(make(...nodes));
      const rows = Array.from({ length: 70 }, (_, i) => ({
        id: "r" + i, topics: [...new Set(Array.from({ length: rand(4) }, () => "n" + rand(nodes.length)))],
      }));
      const ix = buildTopicIndex(graph, rows);
      const original = new Map(nodes.map(n => [n.id, n.parents ?? []]));
      // Deliberately no use of engine closure/postings. Walk parents independently per row.
      function contains(child: string, ancestor: string): boolean {
        const stack = [child];
        const seen = new Set<string>();
        while (stack.length) {
          const top = stack.pop()!;
          if (top === ancestor) return true;
          if (seen.has(top)) continue;
          seen.add(top);
          stack.push(...original.get(top)!);
        }
        return false;
      }
      for (let q = 0; q < 20; q++) {
        const picks = Array.from({ length: rand(4) }, () => "n" + rand(nodes.length));
        for (const exact of [false, true]) for (const mode of ["all", "any"] as const) {
          const expected = !picks.length ? rows : rows.filter(r => {
            const hits = picks.map(p => r.topics.some(t => exact ? t === p : contains(t, p)));
            return mode === "all" ? hits.every(Boolean) : hits.some(Boolean);
          });
          assert.deepEqual(sorted(queryTopics(ix, picks, mode, exact)), sorted(expected.map(r => r.id)));
        }
      }
    }
  });

  it("bounds depth in both input orders, symmetric degree, closure, row count, selection and postings", () => {
    const chain = Array.from({ length: TOPIC_LIMITS.depth + 1 }, (_, i) => node("n" + i, i ? ["n" + (i - 1)] : []));
    assert.throws(() => parseTopicGraph(make(...chain)), /depth limit/);
    assert.throws(() => parseTopicGraph(make(...chain.reverse())), /depth limit/);
    assert.throws(() => parseTopicGraph(make(node("a"), ...Array.from({ length: TOPIC_LIMITS.related + 1 }, (_, i) => ({
      ...node("n" + i), related: ["a"],
    })))), /degree limit/);
    assert.throws(() => parseTopicGraph(make(...Array.from({ length: TOPIC_LIMITS.concepts + 1 }, (_, i) => node("n" + i)))), /exceeds/);
    // Dense layered DAG, depth 25 < cap but many distinct ancestor pairs.
    const dense: Concept[] = [];
    for (let level = 0; level < 24; level++) for (let i = 0; i < 8; i++) {
      dense.push(node(`n${level}-${i}`, level ? Array.from({ length: 8 }, (_, j) => `n${level - 1}-${j}`) : []));
    }
    const parents = Array.from({ length: 8 }, (_, j) => `n23-${j}`);
    assert.throws(() => parseTopicGraph(make(...dense, ...Array.from({ length: 1800 }, (_, i) => node("leaf" + i, parents)))), /closure limit/);
    const graph = parseTopicGraph(make(...dense, node("leaf", parents)));
    assert.throws(() => buildTopicIndex(graph, Array(TOPIC_LIMITS.rows + 1).fill({ id: "r", topics: [] })), /row limit/);
    assert.throws(() => buildTopicIndex(graph, Array.from({ length: 6000 }, (_, i) => ({ id: "r" + i, topics: ["leaf"] }))), /posting limit/);
    const ix = buildTopicIndex(graph, [{ id: "r", topics: ["leaf"] }]);
    assert.deepEqual([...queryTopics(ix, Array(TOPIC_LIMITS.selection + 1).fill("leaf"), "any")], []);
    // A substantial valid corpus, no latency assertion dependent on the CI machine.
    const corpus: AuthorizedTopicRow[] = Array.from({ length: 10_000 }, (_, i) => ({ id: "r" + i, topics: ["n0-0"] }));
    assert.equal(queryTopics(buildTopicIndex(graph, corpus), ["n0-0"], "all").size, 10_000);
  });
});
