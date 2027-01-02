import fs from "fs";
import path from "path";
import { parseYaml } from "@/lib/parse-yaml";
import { isSafeSlug } from "./slug"; // relative: also loaded by scripts/sync-sources.ts
import { parseTelegramChatId } from "./telegram";

/**
 * Registry of content sources: `config/sources.yaml` in this repository.
 *
 * A **customer** owns any number of **sources** (repositories or folders). Every source has the same
 * layout, and each part is optional:
 *
 *   config/students.yaml, config/admins.yaml
 *   content/offerings/<slug>/..., content/sites/<slug>/...
 *
 * Everything a customer's sources provide is combined (union). Students and admins only ever apply
 * to offerings and sites of the **same customer**. See docs/content-sources.md.
 */

/**
 * Marks the one source per customer that receives paid enrollments (#21): the Stripe webhook writes
 * `config/enrollments/<yyyy-mm>/<checkout session>.yaml` there. For a GitHub source, `tokenEnv` names
 * the environment variable holding a token with Contents: Read and write on that repository.
 */
export type EnrollmentsTarget = { tokenEnv?: string };

/**
 * Owners publish lesson and page drafts from the admin straight into this GitHub source (a commit
 * through the GitHub API); the scheduled redeploy then picks it up. `tokenEnv` names the variable
 * holding a token with Contents: Read and write on that repository.
 */
export type PublishTarget = { tokenEnv: string };

export type SourceSpec =
  /** This repository (its own `config/` and `content/`). */
  | { id: string; type: "self"; path?: string }
  /** A GitHub repository, cloned before the build into `external-content/<customer>/<id>/`. */
  | {
      id: string;
      type: "github";
      repo: string;
      ref?: string;
      path?: string;
      tokenEnv?: string;
      enrollments?: EnrollmentsTarget;
      publish?: PublishTarget;
    }
  /** A folder on disk, relative to this repository (local development, self-hosting, tests). */
  | { id: string; type: "dir"; dir: string; path?: string; enrollments?: EnrollmentsTarget };

export type CustomerSpec = {
  id: string;
  title?: string;
  sources: SourceSpec[];
  /**
   * Bunny Stream library ids this customer owns. Lesson videos are signed only for libraries of the
   * offering's own customer, so one customer's content can't mint links to another's recordings.
   */
  bunnyLibraries?: string[];
  /**
   * Telegram group ids this customer owns (#116). One platform bot serves every customer: a group
   * listed here is paused while an offering of another customer names it. A group nobody lists
   * keeps working; the admin Telegram page says it isn't assigned yet.
   */
  telegramChats?: string[];
};

export type SourcesConfig = { customers: CustomerSpec[] };

export const SOURCES_FILE = path.join("config", "sources.yaml");
/** Where GitHub sources are cloned; gitignored. */
export const EXTERNAL_CONTENT_DIR = "external-content";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^[A-Za-z0-9_./-]+$/;
const ENV_RE = /^[A-Z][A-Z0-9_]*$/;

function prefix(msg: string) {
  return `sources.yaml: ${msg}`;
}

function optionalString(o: Record<string, unknown>, key: string, where: string): string | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(prefix(`${where}.${key} must be a non-empty string`));
  }
  return v.trim();
}

function safeRelativePath(p: string, where: string): string {
  const norm = path.posix.normalize(p.replace(/\\/g, "/"));
  if (path.posix.isAbsolute(norm) || norm === ".." || norm.startsWith("../")) {
    throw new Error(prefix(`${where} must be a relative path inside the source, got ${JSON.stringify(p)}`));
  }
  return norm === "." ? "" : norm;
}

function defaultSourceId(raw: Record<string, unknown>): string | undefined {
  if (raw.self === true || raw.repo === "self") return "self";
  if (typeof raw.repo === "string") return raw.repo.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  if (typeof raw.dir === "string") {
    return path.basename(raw.dir.trim()).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  }
  return undefined;
}

function parseSource(raw: unknown, where: string): SourceSpec {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix(`${where} must be a mapping`));
  }
  const o = raw as Record<string, unknown>;
  const isSelf = o.self === true || o.repo === "self";
  if (!isSelf && typeof o.repo !== "string" && !(typeof o.dir === "string" && o.dir.trim())) {
    throw new Error(prefix(`${where} needs one of: self: true, repo: owner/name, dir: <folder>`));
  }
  const id = optionalString(o, "id", where) ?? defaultSourceId(o);
  if (!id || !isSafeSlug(id)) {
    throw new Error(prefix(`${where}.id must be a lowercase slug (got ${JSON.stringify(id)})`));
  }
  const sub = optionalString(o, "path", where);
  const pathPart = sub !== undefined ? { path: safeRelativePath(sub, `${where}.path`) } : {};

  if (o.self === true || o.repo === "self") {
    if (o.enrollments !== undefined) {
      throw new Error(prefix(`${where}.enrollments: paid enrollments go to a users repository or folder, not to this repository`));
    }
    if (o.publish !== undefined) throw new Error(prefix(`${where}.publish is only for GitHub content sources, not this repository`));
    return { id, type: "self", ...pathPart };
  }
  if (typeof o.repo === "string") {
    const repo = o.repo.trim();
    if (!REPO_RE.test(repo)) {
      throw new Error(prefix(`${where}.repo must look like owner/name, got ${JSON.stringify(repo)}`));
    }
    const ref = optionalString(o, "ref", where);
    if (ref !== undefined && !REF_RE.test(ref)) {
      throw new Error(prefix(`${where}.ref has unexpected characters: ${JSON.stringify(ref)}`));
    }
    const tokenEnv = optionalString(o, "tokenEnv", where);
    if (tokenEnv !== undefined && !ENV_RE.test(tokenEnv)) {
      throw new Error(
        prefix(`${where}.tokenEnv must be an environment variable NAME like GITHUB_TOKEN_ACME (not the token itself)`)
      );
    }
    const enrollments = parseEnrollmentsTarget(o, where, true);
    const publish = parsePublishTarget(o, where);
    return {
      id,
      type: "github",
      repo,
      ...(ref ? { ref } : {}),
      ...pathPart,
      ...(tokenEnv ? { tokenEnv } : {}),
      ...(enrollments ? { enrollments } : {}),
      ...(publish ? { publish } : {}),
    };
  }
  if (typeof o.dir === "string" && o.dir.trim()) {
    if (o.publish !== undefined) throw new Error(prefix(`${where}.publish is only for GitHub sources (a folder is written directly)`));
    const enrollments = parseEnrollmentsTarget(o, where, false);
    return { id, type: "dir", dir: o.dir.trim(), ...pathPart, ...(enrollments ? { enrollments } : {}) };
  }
  throw new Error(prefix(`${where} needs one of: self: true, repo: owner/name, dir: <folder>`));
}

/**
 * `enrollments: true` on a folder source; on a GitHub source `enrollments: { tokenEnv: NAME }`, a
 * write token separate from the read-only `tokenEnv` used to clone.
 */
function parsePublishTarget(o: Record<string, unknown>, where: string): PublishTarget | undefined {
  const raw = o.publish;
  if (raw === undefined || raw === false) return undefined;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix(`${where}.publish must be { tokenEnv: NAME } (a token with Contents: Read and write)`));
  }
  const tokenEnv = optionalString(raw as Record<string, unknown>, "tokenEnv", `${where}.publish`);
  if (!tokenEnv || !ENV_RE.test(tokenEnv)) {
    throw new Error(prefix(`${where}.publish.tokenEnv must be an environment variable NAME like GITHUB_TOKEN_PUBLISH_ACME`));
  }
  return { tokenEnv };
}

function parseEnrollmentsTarget(o: Record<string, unknown>, where: string, github: boolean): EnrollmentsTarget | undefined {
  const raw = o.enrollments;
  if (raw === undefined || raw === false) return undefined;
  if (!github) {
    if (raw !== true) throw new Error(prefix(`${where}.enrollments must be true for a folder source`));
    return {};
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix(`${where}.enrollments must be { tokenEnv: NAME } (a token with Contents: Read and write)`));
  }
  const tokenEnv = optionalString(raw as Record<string, unknown>, "tokenEnv", `${where}.enrollments`);
  if (!tokenEnv || !ENV_RE.test(tokenEnv)) {
    throw new Error(prefix(`${where}.enrollments.tokenEnv must be an environment variable NAME like GITHUB_TOKEN_ENROLLMENTS_ACME`));
  }
  return { tokenEnv };
}

export function validateSourcesContent(raw: unknown): SourcesConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix("root must be a mapping"));
  }
  const root = raw as Record<string, unknown>;
  if (!Array.isArray(root.customers) || root.customers.length === 0) {
    throw new Error(prefix('"customers" must be a non-empty list'));
  }

  const customers: CustomerSpec[] = [];
  const customerIds = new Set<string>();
  let selfOwner: string | null = null;
  const libraryOwner = new Map<string, string>();
  const chatOwner = new Map<string, string>();

  root.customers.forEach((rawCustomer, ci) => {
    const where = `customers[${ci}]`;
    if (rawCustomer === null || typeof rawCustomer !== "object" || Array.isArray(rawCustomer)) {
      throw new Error(prefix(`${where} must be a mapping`));
    }
    const c = rawCustomer as Record<string, unknown>;
    const id = typeof c.id === "string" ? c.id.trim() : "";
    if (!isSafeSlug(id)) {
      throw new Error(prefix(`${where}.id must be a lowercase slug`));
    }
    if (customerIds.has(id)) {
      throw new Error(prefix(`duplicate customer id "${id}"`));
    }
    customerIds.add(id);
    const title = optionalString(c, "title", where);

    if (!Array.isArray(c.sources) || c.sources.length === 0) {
      throw new Error(prefix(`${where}.sources must be a non-empty list`));
    }
    const sourceIds = new Set<string>();
    const sources = c.sources.map((s, si) => {
      const src = parseSource(s, `${where}.sources[${si}]`);
      if (sourceIds.has(src.id)) {
        throw new Error(prefix(`${where}: duplicate source id "${src.id}" (set a distinct "id")`));
      }
      sourceIds.add(src.id);
      if (src.type === "self") {
        if (selfOwner) {
          throw new Error(prefix(`"self" is listed by both "${selfOwner}" and "${id}"; only one customer may own it`));
        }
        selfOwner = id;
      }
      return src;
    });

    const targets = sources.filter((src) => src.type !== "self" && src.enrollments);
    if (targets.length > 1) {
      throw new Error(prefix(`${where}: only one source may receive enrollments (found ${targets.map((t) => t.id).join(", ")})`));
    }

    let bunnyLibraries: string[] | undefined;
    if (c.bunnyLibraries !== undefined) {
      if (!Array.isArray(c.bunnyLibraries)) {
        throw new Error(prefix(`${where}.bunnyLibraries must be a list of Bunny library ids`));
      }
      bunnyLibraries = c.bunnyLibraries.map((raw, li) => {
        const lib = typeof raw === "number" && Number.isInteger(raw) ? String(raw) : typeof raw === "string" ? raw.trim() : "";
        if (!/^\d{1,12}$/.test(lib)) {
          throw new Error(prefix(`${where}.bunnyLibraries[${li}] must be a numeric Bunny library id`));
        }
        const prev = libraryOwner.get(lib);
        if (prev && prev !== id) {
          throw new Error(prefix(`Bunny library ${lib} is listed by both "${prev}" and "${id}"; a library belongs to one customer`));
        }
        libraryOwner.set(lib, id);
        return lib;
      });
    }

    let telegramChats: string[] | undefined;
    if (c.telegramChats !== undefined) {
      if (!Array.isArray(c.telegramChats)) {
        throw new Error(prefix(`${where}.telegramChats must be a list of Telegram group ids`));
      }
      telegramChats = c.telegramChats.map((raw, ti) => {
        // A number too long to be exact would name another group: such an id must be quoted.
        const chat = typeof raw === "number" && !Number.isSafeInteger(raw) ? null : parseTelegramChatId(raw);
        if (!chat) {
          throw new Error(prefix(`${where}.telegramChats[${ti}] must be a Telegram group id like "-1001234567890"`));
        }
        const prev = chatOwner.get(chat);
        if (prev && prev !== id) {
          throw new Error(prefix(`Telegram group ${chat} is listed by both "${prev}" and "${id}"; a group belongs to one customer`));
        }
        chatOwner.set(chat, id);
        return chat;
      });
    }

    customers.push({
      id,
      ...(title ? { title } : {}),
      sources,
      ...(bunnyLibraries ? { bunnyLibraries } : {}),
      ...(telegramChats ? { telegramChats } : {}),
    });
  });

  return { customers };
}

/** Used when `config/sources.yaml` does not exist: this repository is the only source. */
export const DEFAULT_SOURCES: SourcesConfig = {
  customers: [{ id: "default", sources: [{ id: "self", type: "self" }] }],
};

export function loadSourcesConfig(projectRoot: string = process.cwd()): SourcesConfig {
  const file = path.join(/*turbopackIgnore: true*/ projectRoot, SOURCES_FILE);
  // Every content lookup starts here, so the parsed file is kept: for the process lifetime in
  // production (the file is part of the deployment), and until it changes elsewhere.
  const production = process.env.NODE_ENV === "production";
  const hit = sourcesCache.get(file);
  if (hit && production) return hit.config;
  let stamp = "missing";
  try {
    const st = fs.statSync(/*turbopackIgnore: true*/ file);
    stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    stamp = "missing";
  }
  if (hit && hit.stamp === stamp) return hit.config;
  const config = stamp === "missing" ? DEFAULT_SOURCES : validateSourcesContent(parseYaml(fs.readFileSync(file, "utf8")));
  sourcesCache.set(file, { stamp, config });
  return config;
}

const sourcesCache = new Map<string, { stamp: string; config: SourcesConfig }>();

/** Folder a GitHub source is cloned into. */
export function githubCloneDir(projectRoot: string, customerId: string, sourceId: string): string {
  return path.join(/*turbopackIgnore: true*/ projectRoot, EXTERNAL_CONTENT_DIR, customerId, sourceId);
}

/** Root folder (with `config/` and `content/`) a source provides, whether or not it exists. */
export function sourceRootDir(projectRoot: string, customerId: string, source: SourceSpec): string {
  let base: string;
  if (source.type === "self") base = projectRoot;
  else if (source.type === "github") base = githubCloneDir(projectRoot, customerId, source.id);
  else base = path.resolve(/*turbopackIgnore: true*/ projectRoot, source.dir);
  return source.path ? path.join(/*turbopackIgnore: true*/ base, source.path) : base;
}

/** Customer that lists `libraryId` under `bunnyLibraries`, or null. */
export function bunnyLibraryOwner(libraryId: string, projectRoot: string = process.cwd()): string | null {
  for (const c of loadSourcesConfig(projectRoot).customers) {
    if (c.bunnyLibraries?.includes(libraryId)) return c.id;
  }
  return null;
}

/** The Bunny libraries this customer lists, in the order of sources.yaml. */
export function customerBunnyLibraries(customerId: string, projectRoot: string = process.cwd()): string[] {
  return loadSourcesConfig(projectRoot).customers.find((c) => c.id === customerId)?.bunnyLibraries ?? [];
}

/** Customer that lists the Telegram group `chatId` under `telegramChats`, or null. */
export function telegramChatOwner(chatId: string, projectRoot: string = process.cwd()): string | null {
  for (const c of loadSourcesConfig(projectRoot).customers) {
    if (c.telegramChats?.includes(chatId)) return c.id;
  }
  return null;
}

/** The customer's source that receives paid enrollments (`enrollments:` in sources.yaml), or null. */
export function enrollmentsSource(customerId: string, projectRoot: string = process.cwd()): Exclude<SourceSpec, { type: "self" }> | null {
  const customer = loadSourcesConfig(projectRoot).customers.find((c) => c.id === customerId);
  const src = customer?.sources.find((s) => s.type !== "self" && s.enrollments);
  return src && src.type !== "self" ? src : null;
}
