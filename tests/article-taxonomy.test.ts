import assert from "node:assert/strict";
import test from "node:test";
import { articleTopicMembership, matchesArticleTopics, type ArticleTaxonomy } from "../lib/article-taxonomy";
import { buildTopicIndex, queryTopics, parseTopicGraph, publicTopicPayload } from "../lib/topic-taxonomy";

test("client ancestor membership matches engine All/Any on every pair of a diamond", () => {
  const ids = ["root", "tax", "retire", "roth", "unrelated"];
  const parentLists = [[], ["root"], ["root"], ["tax", "retire"], []];
  const graph = parseTopicGraph({ version: 1, concepts: ids.map((id, i) => ({
    id, slug: id, labels: { en: { preferred: id }, ru: { preferred: id } }, parents: parentLists[i],
  })) });
  const articles = [
    { id: "alpha", topics: ["roth"] }, { id: "beta", topics: ["tax"] },
    { id: "gamma", topics: ["retire"] }, { id: "delta", topics: [] },
    { id: "epsilon", topics: ["unrelated"] },
  ];
  const index = buildTopicIndex(graph, articles);
  const publicPayload = publicTopicPayload(index, "en");
  const data: ArticleTaxonomy = {
    concepts: publicPayload.concepts.map(c => ({ id: c.id, label: c.label, parents: c.parents, count: c.inclusiveCount })),
    rows: publicPayload.rows.filter(row => row.topics.length).map(row => ({ href: "/s/blog/" + row.id, topics: row.topics })),
  };
  const membership = articleTopicMembership(data);
  assert.deepEqual([...membership.get("/s/blog/alpha")!].sort(), ["retire", "root", "roth", "tax"]);
  for (const mode of ["all", "any"] as const) {
    for (const selected of [[], ...ids.map(id => [id]), ...ids.flatMap(a => ids.map(b => [a, b]))]) {
      const actual = new Set(articles.filter(article => matchesArticleTopics(membership.get("/s/blog/" + article.id), selected, mode)).map(article => article.id));
      assert.deepEqual(actual, queryTopics(index, selected, mode));
    }
    assert.equal(matchesArticleTopics(membership.get("/s/other/alpha"), ["root"], mode), false);
    assert.equal(matchesArticleTopics(membership.get("/s/other/alpha"), [], mode), true);
  }
});
