/** Which commits stay when old history is trimmed (lib/history-trim/plan.ts). On real repositories: tests/history-trim.test.ts. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { limitDay, parseHistory, planTrim, secondsOf, type Commit } from "../lib/history-trim/plan";

const LIMIT = 100;

/** "P2:110:P1" is commit P2, committed at 110, built on P1. */
const history = (text: string): Commit[] =>
  text.split(" ").map((c) => {
    const [id, at, parents] = c.split(":");
    return { id: id!, at: Number(at), parents: parents ? parents.split(",") : [] };
  });

function plan(text: string) {
  const { start, stay, older, leftOut } = planTrim(history(text), LIMIT);
  return { start: start?.id, stay: stay.map((c) => c.id).join(" "), older, leftOut };
}

describe("history trim: the limit", () => {
  it("is the same day so many months earlier, or the last day of a shorter month", () => {
    assert.equal(limitDay(new Date("2027-01-02T23:59:00Z"), 12), "2026-01-02");
    assert.equal(limitDay(new Date("2028-02-29T00:00:00Z"), 12), "2027-02-28");
    assert.equal(limitDay(new Date("2027-08-31T12:00:00Z"), 6), "2027-02-28");
    assert.equal(secondsOf("2027-01-02"), Date.UTC(2027, 0, 2) / 1000);
  });

  it("is the first moment that stays", () => {
    assert.deepEqual(plan("a:98 b:99:a c:100:b"), { start: "b", stay: "c", older: 2, leftOut: 0 });
  });
});

describe("history trim: which commits stay", () => {
  it("reads what git lists", () => {
    assert.deepEqual(parseHistory("5 a\n6 b a\n7 c b a\n"), history("a:5 b:6:a c:7:b,a"));
  });

  it("has no start when nothing is older, and keeps nothing else when everything is", () => {
    assert.deepEqual(plan("a:100 b:110:a"), { start: undefined, stay: "a b", older: 0, leftOut: 0 });
    assert.deepEqual(plan("a:10 b:20:a"), { start: "b", stay: "", older: 2, leftOut: 0 });
  });

  it("a wrong old date doesn't take the commits before it along", () => {
    assert.deepEqual(plan("a:10 b:110:a c:1:b d:120:c"), { start: "a", stay: "b c d", older: 1, leftOut: 0 });
    assert.deepEqual(plan("a:10 b:110:a c:1:b"), { start: "a", stay: "b c", older: 1, leftOut: 0 });
  });

  it("a wrong later date keeps more, not less", () => {
    assert.deepEqual(plan("a:10 b:999:a c:30:b d:120:c"), { start: "a", stay: "b c d", older: 1, leftOut: 0 });
  });

  it("keeps a side branch that began at the start or later", () => {
    assert.deepEqual(plan("a:10 b:20:a side:105:b c:110:b m:120:c,side"), { start: "b", stay: "side c m", older: 2, leftOut: 0 });
  });

  it("leaves out a side branch from before the start, but not its merge", () => {
    assert.deepEqual(plan("a:10 side:105:a b:20:a c:110:b d:115:c m:120:d,side e:130:m"), { start: "b", stay: "c d m e", older: 2, leftOut: 1 });
  });

  it("finds the line with the most later commits, also when a pull made it the second parent", () => {
    // One commit in an old clone, then `git pull`: the merge names the local commit first.
    assert.deepEqual(plan("a:10 local:118:a p1:90:a p2:101:p1 p3:110:p2 m:120:local,p3"), { start: "p1", stay: "p2 p3 m", older: 2, leftOut: 1 });
    // The last old commit of a side branch is later than that of the branch itself.
    assert.deepEqual(plan("a:10 s1:99:a s2:118:s1 b:90:a c:101:b d:110:c m:120:d,s2"), { start: "b", stay: "c d m", older: 3, leftOut: 1 });
  });

  it("between two such lines of the same length takes the later start", () => {
    assert.deepEqual(plan("a:10 side:105:a b:20:a c:110:b m:120:c,side"), { start: "b", stay: "c m", older: 2, leftOut: 1 });
    assert.deepEqual(plan("a:10 b:20:a c:110:b side:105:a m:120:c,side"), { start: "b", stay: "c m", older: 2, leftOut: 1 });
  });

  it("a history of its own that was merged stays if all of it is later", () => {
    assert.deepEqual(plan("a:10 b:110:a own:105 m:120:b,own"), { start: "a", stay: "b own m", older: 1, leftOut: 0 });
    assert.deepEqual(plan("own:5 a:101 b:110:a m:120:b,own"), { start: "own", stay: "a b m", older: 1, leftOut: 0 });
  });
});
