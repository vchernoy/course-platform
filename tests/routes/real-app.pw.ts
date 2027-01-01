/** The tests of the real app must never use a real key from a developer's .env files (tests/routes/real-app.ts). */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { NO_ENV_FILES } from "./real-app";

test("Next doesn't load .env files into the app under test", ({}, testInfo) => {
  const dir = testInfo.outputPath("app");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".env.local"), "FROM_A_FILE=yes\n");
  // What `next start` does with the folder of the app.
  const script = `require("@next/env").loadEnvConfig(${JSON.stringify(dir)}); process.stdout.write(process.env.FROM_A_FILE ?? "nothing");`;
  const loaded = (mark: object) => execFileSync(process.execPath, ["-e", script], { env: { PATH: process.env.PATH, NODE_ENV: "production", ...mark }, encoding: "utf8" });
  expect(loaded({})).toBe("yes");
  expect(loaded(NO_ENV_FILES)).toBe("nothing");
});
