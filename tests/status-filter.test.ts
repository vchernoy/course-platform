/** The admin inboxes' status filter (lib/status-filter.ts). */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { countByStatus, filterByShow, parseShow } from "../lib/status-filter";

const items = [
  { id: "a", status: "new" as const },
  { id: "b", status: "answered" as const },
  { id: "c", status: "answered" as const },
  { id: "d", status: "closed" as const },
];

test("?show= is a status or all; anything else is new", () => {
  for (const v of ["new", "answered", "closed", "all"]) assert.equal(parseShow(v), v);
  for (const v of [undefined, "", "ALL", "toString", ["all"], "constructor"]) assert.equal(parseShow(v), "new");
});

test("filters by status, keeps the item just acted on, and counts each status", () => {
  assert.deepEqual(filterByShow(items, "answered").map((x) => x.id), ["b", "c"]);
  assert.deepEqual(filterByShow(items, "new", "d").map((x) => x.id), ["a", "d"]);
  assert.deepEqual(filterByShow(items, "all").map((x) => x.id), ["a", "b", "c", "d"]);
  assert.deepEqual(countByStatus(items), { new: 1, answered: 2, closed: 1 });
});
