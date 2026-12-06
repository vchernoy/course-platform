import fs from "node:fs";
import { describe, expect, it } from "vitest";

// Vercel Schedules (which replaced Cron Jobs) call `path` with POST unless told otherwise, and keeping
// the old `crons` next to them would run each job twice.
const config = JSON.parse(fs.readFileSync("vercel.json", "utf8")) as {
  crons?: unknown;
  schedules: Record<string, { path: string; requestMethod?: string }>;
};

describe("vercel.json schedules", () => {
  it("has no legacy crons", () => expect(config.crons).toBeUndefined());

  it.each(Object.entries(config.schedules))("%s calls a GET route that exists", (_name, s) => {
    expect(s.requestMethod).toBe("GET");
    const route = fs.readFileSync(`app${s.path}/route.ts`, "utf8");
    expect(route).toMatch(/export async function GET\(/);
  });
});
