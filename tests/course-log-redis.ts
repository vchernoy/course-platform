/**
 * Two stand-ins for Upstash's client, with the commands lib/course-log.ts uses:
 *
 * - FakeUpstash: in memory, with the scripts rewritten in TypeScript, so every test runs anywhere;
 * - realUpstash(): a real redis-server on a socket in a temporary folder, running the real scripts.
 *   tests/course-log.test.ts runs the same tests on both when redis-server is installed.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { EXPIRE_SCRIPT, RECORD_SCRIPT, RESTORE_SCRIPT, upstashCourseLog } from "../lib/course-log";

type Client = Parameters<typeof upstashCourseLog>[0];
type Command = (string | number)[];

function clientOf(run: (command: Command) => Promise<unknown>): Client {
  const pipeline = () => {
    const queue: Command[] = [];
    const p: Record<string, unknown> = { exec: async () => Promise.all(queue.map(run)) };
    for (const name of ["hgetall", "hmget", "ttl", "del", "srem"]) p[name] = (...args: Command) => (queue.push([name, ...args]), p);
    return p;
  };
  return {
    eval: (script: string, keys: string[], args: string[]) => run(["eval", script, keys.length, ...keys, ...args]),
    hgetall: (key: string) => run(["hgetall", key]),
    smembers: (key: string) => run(["smembers", key]),
    pipeline,
  } as unknown as Client;
}

export class FakeUpstash {
  hashes = new Map<string, Map<string, string>>();
  sets = new Map<string, Set<string>>();
  /** Unix seconds. */
  expires = new Map<string, number>();
  /** Requests (a pipeline counts each command, as Upstash bills them). */
  commands: string[] = [];
  fail: Error | null = null;
  now = () => Date.now() / 1000;
  readonly client = clientOf(async (c) => this.run(c));

  private hash(key: string): Map<string, string> | undefined {
    if ((this.expires.get(key) ?? Infinity) <= this.now()) {
      this.hashes.delete(key);
      this.expires.delete(key);
    }
    return this.hashes.get(key);
  }
  private ensure(key: string): Map<string, string> {
    let h = this.hash(key);
    if (!h) this.hashes.set(key, (h = new Map()));
    return h;
  }
  private add(set: string, key: string) {
    this.sets.set(set, (this.sets.get(set) ?? new Set()).add(key));
  }
  private ttl(key: string): number {
    if (!this.hash(key)) return -2;
    const at = this.expires.get(key);
    return at === undefined ? -1 : Math.round(at - this.now());
  }

  private run([name, ...a]: Command): unknown {
    this.commands.push(String(name));
    if (this.fail) throw this.fail;
    const key = String(a[0]);
    if (name === "hgetall") return [...(this.hash(key) ?? new Map<string, string>())].flat();
    if (name === "hmget") return a.slice(1).map((f) => this.hash(key)?.get(String(f)) ?? null);
    if (name === "ttl") return this.ttl(key);
    if (name === "smembers") return [...(this.sets.get(key) ?? [])];
    if (name === "srem") return Number(this.sets.get(key)?.delete(String(a[1])) ?? false);
    if (name === "del") return this.hash(key) ? (this.expires.delete(key), Number(this.hashes.delete(key))) : 0;
    const [script, , log, set, ...argv] = a.map(String) as [string, string, string, string, ...string[]];
    if (script === RECORD_SCRIPT) return this.record(log, set, argv);
    if (script === EXPIRE_SCRIPT) {
      const h = this.hash(log);
      if (h) {
        if (h.get("last") !== argv[0]) return 0;
        if (argv[2]) h.set("ended", argv[2]);
        else h.delete("ended");
        if (argv[3]) h.set("held", argv[3]);
        else h.delete("held");
        this.expires.set(log, Number(argv[1]));
        if (this.hash(log)) return 1;
      }
      this.sets.get(set)?.delete(log);
      return -1;
    }
    if (script === RESTORE_SCRIPT) {
      const [email, course, last, expiry, ended, max, dropped, ...fields] = argv as [string, string, string, string, string, string, string, ...string[]];
      const isNew = !this.hash(log);
      const h = this.ensure(log);
      if (ended && isNew) h.set("ended", ended);
      const setNx = (f: string, v: string) => (h.has(f) ? 0 : (h.set(f, v), 1));
      const fresh = new Set<string>();
      for (let i = 0; i < fields.length; i += 2) if (setNx(fields[i]!, fields[i + 1]!)) fresh.add(fields[i]!);
      let added = fresh.size;
      setNx("email", email);
      setNx("course", course);
      const entries = [...h.keys()].filter((k) => k.includes("|")).sort();
      const over = added > 0 ? entries.slice(0, Math.max(0, entries.length - Number(max))) : [];
      for (const k of over) h.delete(k);
      const back = over.filter((k) => fresh.has(k)).length;
      added -= back;
      const had = Number(h.get("dropped") ?? 0);
      const total = Math.max(had + over.length - back, Number(dropped) + back);
      if (total > had) h.set("dropped", String(total));
      if (Number(last) > Number(h.get("last") ?? 0)) h.set("last", last);
      const exp = Number(expiry);
      if (this.ttl(log) < exp - this.now()) {
        this.expires.set(log, exp);
        h.delete("held");
      } else {
        const held = Number(h.get("held"));
        if (held && exp > held) h.set("held", expiry);
      }
      this.add(set, log);
      return added;
    }
    throw new Error(`unexpected command ${name}`);
  }

  private record(log: string, set: string, argv: string[]): number {
    const [field, nowArg, email, course, max, keep, what, x, y] = argv as [string, string, string, string, string, string, string, string, string];
    const now = Number(nowArg);
    const h = this.hash(log) ?? new Map<string, string>();
    let add = 1;
    let first = now;
    if (what === "video") {
      const from = Math.max(Number(h.get("credited") ?? 0), now - Number(y));
      add = Math.min(Number(x), now - from);
      if (add < 1) return 0;
      h.set("credited", String(from + add));
      first = Math.max(now - add, now - (now % 86_400));
    }
    let n = add;
    let last = now;
    const cur = h.get(field);
    if (cur) {
      const [f, l, c] = cur.split(",").map(Number) as [number, number, number];
      first = Math.min(first, f);
      last = Math.max(last, l);
      n = Math.min(n + c, 999_999_999);
    }
    h.set(field, `${first},${last},${n}${what === "test" ? `,${x},${y}` : ""}`).set("email", email).set("course", course);
    h.delete("ended");
    h.delete("held");
    if (now > Number(h.get("last") ?? 0)) h.set("last", nowArg);
    if (!cur && h.size > Number(max)) {
      const entries = [...h.keys()].filter((k) => k.includes("|")).sort();
      const over = entries.length - Number(max);
      for (const k of entries.slice(0, Math.max(0, over))) h.delete(k);
      if (over > 0) h.set("dropped", String(Number(h.get("dropped") ?? 0) + over));
    }
    this.hashes.set(log, h);
    if (this.ttl(log) < Number(keep)) this.expires.set(log, this.now() + Number(keep));
    this.add(set, log);
    return add;
  }
}

// ---- a real redis-server ----

export const hasRedisServer = spawnSync("redis-server", ["--version"]).status === 0;

/** One reply of the Redis protocol at `at`, or null while it isn't all there. */
function reply(buf: Buffer, at: number): { value: unknown; end: number } | null {
  const eol = buf.indexOf("\r\n", at);
  if (eol < 0) return null;
  const line = buf.toString("utf8", at + 1, eol);
  const type = String.fromCharCode(buf[at]!);
  const next = eol + 2;
  if (type === "+") return { value: line, end: next };
  if (type === "-") return { value: new Error(line), end: next };
  if (type === ":") return { value: Number(line), end: next };
  const n = Number(line);
  if (n < 0) return { value: null, end: next };
  if (type === "$") return buf.length < next + n + 2 ? null : { value: buf.toString("utf8", next, next + n), end: next + n + 2 };
  const list: unknown[] = [];
  let end = next;
  for (let i = 0; i < n; i++) {
    const r = reply(buf, end);
    if (!r) return null;
    list.push(r.value);
    end = r.end;
  }
  return { value: list, end };
}

export async function realUpstash(): Promise<{ client: Client; run: (...command: Command) => Promise<unknown>; close: () => void }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "course-log-redis-"));
  const socketPath = path.join(dir, "s");
  const server: ChildProcess = spawn("redis-server", ["--port", "0", "--unixsocket", socketPath, "--save", "", "--appendonly", "no", "--dir", dir], { stdio: "ignore" });
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const until = Date.now() + 10_000;
    const attempt = () => {
      const s = net.connect(socketPath);
      s.once("connect", () => resolve(s));
      s.once("error", (e) => (Date.now() > until ? reject(e) : void setTimeout(attempt, 50)));
    };
    attempt();
  });
  const waiting: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  let buf: Buffer = Buffer.alloc(0);
  socket.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    for (let r = reply(buf, 0); r; r = buf.length ? reply(buf, 0) : null) {
      buf = buf.subarray(r.end);
      const w = waiting.shift()!;
      if (r.value instanceof Error) w.reject(r.value);
      else w.resolve(r.value);
    }
  });
  const run = (command: Command) =>
    new Promise<unknown>((resolve, reject) => {
      waiting.push({ resolve, reject });
      socket.write(`*${command.length}\r\n${command.map((c) => `$${Buffer.byteLength(String(c))}\r\n${c}\r\n`).join("")}`);
    });
  return {
    client: clientOf(run),
    run: (...c) => run(c),
    close: () => {
      socket.destroy();
      server.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
