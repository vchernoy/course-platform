import fs from "fs";
import { MESSENGER_ERROR, parseMessengerLink } from "@/lib/messenger";
import { parseTelegramChatId } from "@/lib/telegram";
import path from "path";
import yaml from "yaml";
import { listCollectionSlugs, offeringDir, readContentFile } from "@/lib/content-roots";
import { isIsoCalendarDate, parseDuration, type Duration } from "./dates";
import { assertSafeSlug, isSafeSlug } from "@/lib/slug";
import { parseReleaseFields, releaseState, type ReleaseFields } from "@/lib/offering-release";
import { parseHelpRouting, type HelpRouting } from "@/lib/help-routing";
import { parseLiveSession, parseSessionDuration, type LiveSession } from "@/lib/live-sessions";

export type LessonMeta = { slug: string; title: string } & ReleaseFields;
/**
 * A module is one live lesson (e.g. one Zoom session); its `lessons` are the topic pages.
 * Optional fields describe the live session itself.
 */
export type ModuleMeta = ReleaseFields & {
  slug: string;
  title: string;
  lessons: LessonMeta[];
  /** Session date, YYYY-MM-DD. */
  date?: string;
  /**
   * Optional heading that groups consecutive lessons, e.g. "Module 1 · Stocks and bonds" (YAML key
   * `module:`). Lessons with the same value next to each other appear under one heading.
   */
  group?: string;
  /** The lesson's live session (lib/live-sessions.ts). Zoom details are stripped before reaching the browser. */
  live?: LiveSession;
  /** One or two sentences shown on the course overview. */
  description?: string;
  /** Asset id in videos.yaml: the session recording, shown at the top of the module's first page. */
  video?: string;
};

export type OfferingFormat = "course" | "webinar" | "workshop" | "mini-course";

/**
 * Paid enrollment shown on the public page (/p/<slug>). Either:
 * - `amount`: the platform creates a Stripe Checkout for the signed-in buyer and the Stripe webhook
 *   records the enrollment automatically (#21); or
 * - `paymentUrl`: any https checkout (e.g. a Stripe Payment Link); the owner then adds the buyer's
 *   email to students.yaml by hand.
 */
export type OfferingEnrollment = {
  status: "open" | "closed" | "waitlist";
  /** Display text, e.g. "$299" or "Free". Defaults to the formatted `amount`. */
  price?: string;
  /** Price in major units (480 = $480.00) for the platform's own Stripe Checkout. */
  amount?: number;
  /** ISO currency code, lowercase; defaults to "usd". */
  currency?: string;
  /** https checkout link (manual flow). */
  paymentUrl?: string;
  /** https link (form, mailto: is not allowed) for status waitlist. */
  waitlistUrl?: string;
  /** Extra line under the button, e.g. "Includes recordings for 3 months". */
  note?: string;
};
export type RecordingsFrom = "start" | "end" | "joined" | "later-of-end-or-joined";
const RECORDINGS_FROM = new Set<RecordingsFrom>(["start", "end", "joined", "later-of-end-or-joined"]);

export type OfferingVisibility = "private" | "public" | "unlisted";

/** Loaded from `offering.yaml`. Same shape used by sidebar / lesson pages (formerly “course”). */
export type OfferingMeta = {
  title: string;
  format: OfferingFormat;
  modules: ModuleMeta[];
  description?: string;
  startDate?: string;
  endDate?: string;
  /** Optional flag for future publishing workflows; not used for routing yet. */
  published?: boolean;
  /** Access hint for public landing pages; omitted means `private`. */
  visibility?: OfferingVisibility;
  /** Path under the offering folder for a cover/thumbnail; validated only (e.g. dashboard cards later). */
  coverImage?: string;
  /** Paid enrollment for the public page; omitted means no enrollment button. */
  enrollment?: OfferingEnrollment;
  /** How long access lasts, counted from the purchase date (e.g. `course: 3 months`). */
  access?: {
    course?: Duration;
    /** How long limited recordings stay open (#37; lib/recordings.ts). None: not limited separately. */
    recordings?: Duration;
    /** What the recordings period counts from. Default later-of-end-or-joined. */
    from?: RecordingsFrom;
  };
  /**
   * The whole offering unfinished (`draft: true`) or not open yet (`opensAt`), #73: until then only
   * owners and editors see its landing and its course; checkout is off and it isn't listed.
   */
  draft?: boolean;
  opensAt?: string;
  /** Email enrolled students the day before each live session (lib/session-reminders.ts). Off by default. */
  liveReminders?: boolean;
  /** Household members one payment covers (#96); default 1, 0 turns them off. */
  householdSeats?: number;
  /** The stream's private Telegram group (#97); the bot lets only people with access in. */
  telegram?: { chatId: string };
  /** Who gets questions from the Help page, per topic (lib/questions.ts). Default: the owners. */
  help?: HelpRouting;
  /**
   * The course's sales page when it is a site page rather than `/p/<slug>` (`salesPage: { site,
   * page }`, page defaults to `index`). The 403 page of the course links to it for people who may
   * open it (lib/no-access-actions.ts). Checked at build time: lib/config-check.ts.
   */
  salesPage?: OfferingSalesPage;
  /** A Messenger link (https://m.me/…) shown on the Help page and the course's contact forms (lib/messenger.ts). */
  messenger?: string;
};

export type OfferingSalesPage = { site: string; page: string };

/** Alias kept so existing components can import `CourseMeta` without renaming files. */
export type CourseMeta = OfferingMeta;


function prefix(msg: string) {
  return `offering.yaml: ${msg}`;
}

export const CHECKOUT_CURRENCIES = new Set(["usd", "eur", "gbp", "cad", "aud"]);

/** 480 → "$480", 99.5 → "$99.50", other currencies → "480 EUR"-style via Intl. */
export function formatMoney(amount: number, currency: string): string {
  const whole = Number.isInteger(amount);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${whole ? amount : amount.toFixed(2)} ${currency.toUpperCase()}`;
  }
}

const FORMATS = new Set<OfferingFormat>(["course", "webinar", "workshop", "mini-course"]);
const VISIBILITIES = new Set<OfferingVisibility>(["private", "public", "unlisted"]);

function httpsUrl(raw: unknown, where: string): string {
  if (typeof raw !== "string") throw new Error(prefix(`${where} must be an https URL`));
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(prefix(`${where} must be an https URL`));
  }
  if (u.protocol !== "https:") throw new Error(prefix(`${where} must be an https URL`));
  return u.toString();
}

function parseEnrollment(raw: unknown): OfferingEnrollment {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix("enrollment must be a mapping"));
  }
  const e = raw as Record<string, unknown>;
  const status = e.status;
  if (status !== "open" && status !== "closed" && status !== "waitlist") {
    throw new Error(prefix('enrollment.status must be "open", "closed" or "waitlist"'));
  }
  const out: OfferingEnrollment = { status };
  for (const key of ["price", "note"] as const) {
    if (e[key] !== undefined) {
      if (typeof e[key] !== "string" || !(e[key] as string).trim()) {
        throw new Error(prefix(`enrollment.${key} must be a non-empty string`));
      }
      out[key] = (e[key] as string).trim();
    }
  }
  if (e.amount !== undefined) {
    const amount = e.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 100000) {
      throw new Error(prefix("enrollment.amount must be a price like 480 or 99.50 (major units, more than 0)"));
    }
    if (Math.round(amount * 100) / 100 !== amount) {
      throw new Error(prefix("enrollment.amount can have at most 2 decimals"));
    }
    out.amount = amount;
  }
  if (e.currency !== undefined) {
    // Two-decimal currencies only, so amount × 100 is always Stripe's minor unit.
    if (typeof e.currency !== "string" || !CHECKOUT_CURRENCIES.has(e.currency.trim().toLowerCase())) {
      throw new Error(prefix(`enrollment.currency must be one of ${[...CHECKOUT_CURRENCIES].join(", ")}`));
    }
    out.currency = e.currency.trim().toLowerCase();
  }
  if (e.paymentUrl !== undefined) out.paymentUrl = httpsUrl(e.paymentUrl, "enrollment.paymentUrl");
  if (e.waitlistUrl !== undefined) out.waitlistUrl = httpsUrl(e.waitlistUrl, "enrollment.waitlistUrl");
  if (out.amount !== undefined && out.paymentUrl) {
    throw new Error(prefix("enrollment: set either amount (platform checkout) or paymentUrl (payment link), not both"));
  }
  if (status === "open" && out.amount === undefined && !out.paymentUrl) {
    throw new Error(prefix("enrollment.amount or enrollment.paymentUrl is required when enrollment.status is open"));
  }
  if (out.amount !== undefined && !out.price) out.price = formatMoney(out.amount, out.currency ?? "usd");
  return out;
}

/** Validates parsed YAML from `offering.yaml`. */
export function validateOfferingContent(raw: unknown): OfferingMeta {
  if (raw === null || typeof raw !== "object") {
    throw new Error(prefix(`root must be a mapping (object). Got: ${String(raw)}`));
  }

  const o = raw as Record<string, unknown>;

  if (typeof o.title !== "string" || !o.title.trim()) {
    throw new Error(prefix('"title" is required and must be a non-empty string'));
  }

  if (!("format" in o)) {
    throw new Error(prefix('"format" is required'));
  }
  if (typeof o.format !== "string" || !FORMATS.has(o.format.trim() as OfferingFormat)) {
    throw new Error(
      prefix(`"format" must be one of: course | webinar | workshop | mini-course`)
    );
  }
  const format = o.format.trim() as OfferingFormat;

  if (typeof o.description === "string" && o.description.trim()) {
    /* optional — stored below */
  }
  if ("description" in o && o.description != null && typeof o.description !== "string") {
    throw new Error(prefix('"description" must be a string when set'));
  }

  if ("startDate" in o && o.startDate != null && typeof o.startDate !== "string") {
    throw new Error(prefix('"startDate" must be a string when set'));
  }
  if ("endDate" in o && o.endDate != null && typeof o.endDate !== "string") {
    throw new Error(prefix('"endDate" must be a string when set'));
  }

  if ("published" in o && o.published !== undefined && typeof o.published !== "boolean") {
    throw new Error(prefix('"published" must be a boolean when set'));
  }
  if (o.householdSeats !== undefined && (typeof o.householdSeats !== "number" || !Number.isInteger(o.householdSeats) || o.householdSeats < 0 || o.householdSeats > 10)) {
    throw new Error(prefix('"householdSeats" must be a whole number from 0 to 10'));
  }
  if (o.telegram !== undefined) {
    const t = o.telegram as Record<string, unknown> | null;
    if (!t || typeof t !== "object" || Array.isArray(t) || !parseTelegramChatId(t.chatId)) {
      throw new Error(prefix('"telegram" must be { chatId: -100… } (the group id the bot posts when it is made an admin)'));
    }
  }
  if (o.salesPage !== undefined) {
    const sp = o.salesPage as Record<string, unknown> | null;
    const bad = () => new Error(prefix('"salesPage" must be { site: <site slug>, page: <page slug> } (page defaults to index)'));
    if (!sp || typeof sp !== "object" || Array.isArray(sp)) throw bad();
    if (Object.keys(sp).some((k) => k !== "site" && k !== "page")) throw bad();
    const site = typeof sp.site === "string" ? sp.site.trim() : "";
    const page = sp.page === undefined ? "index" : typeof sp.page === "string" ? sp.page.trim() : "";
    if (!isSafeSlug(site) || (page !== "index" && !isSafeSlug(page))) throw bad();
  }
  if (o.messenger !== undefined && !parseMessengerLink(o.messenger)) throw new Error(prefix(MESSENGER_ERROR));
  if ("liveReminders" in o && o.liveReminders !== undefined && typeof o.liveReminders !== "boolean") {
    throw new Error(prefix('"liveReminders" must be true or false'));
  }

  if ("visibility" in o && o.visibility !== undefined) {
    if (
      typeof o.visibility !== "string" ||
      !VISIBILITIES.has(o.visibility.trim() as OfferingVisibility)
    ) {
      throw new Error(prefix(`"visibility" must be one of: private | public | unlisted`));
    }
  }

  if ("coverImage" in o && o.coverImage != null && typeof o.coverImage !== "string") {
    throw new Error(prefix('"coverImage" must be a string when set'));
  }

  // Two spellings of the same structure: `lessons:` → `pages:` (what students see), or the original
  // `modules:` → `lessons:`. Internally a ModuleMeta is one lesson and its `lessons` are its pages.
  if ("lessons" in o && "modules" in o) {
    throw new Error(prefix('use either "lessons" (with "pages") or "modules" (with "lessons"), not both'));
  }
  const top = "lessons" in o ? "lessons" : "modules";
  const inner = top === "lessons" ? "pages" : "lessons";
  const rawModules = o[top];

  if (rawModules === undefined) {
    throw new Error(prefix('"lessons" is required'));
  }

  if (!Array.isArray(rawModules)) {
    throw new Error(prefix(`"${top}" must be an array`));
  }

  if (rawModules.length === 0) {
    throw new Error(prefix(`"${top}" must contain at least one ${top === "modules" ? "module" : "lesson"}`));
  }

  const modules: ModuleMeta[] = [];

  for (let mi = 0; mi < rawModules.length; mi++) {
    const mod = rawModules[mi];
    if (mod === null || typeof mod !== "object") {
      throw new Error(prefix(`${top}[${mi}] must be an object`));
    }
    const m = mod as Record<string, unknown>;

    if (typeof m.slug !== "string" || !m.slug.trim()) {
      throw new Error(prefix(`${top}[${mi}].slug must be a non-empty string`));
    }
    const moduleSlug = m.slug.trim();
    if (!isSafeSlug(moduleSlug)) {
      throw new Error(prefix(`${top}[${mi}].slug has invalid format: ${JSON.stringify(moduleSlug)}`));
    }
    if (typeof m.title !== "string" || !m.title.trim()) {
      throw new Error(prefix(`${top}[${mi}].title must be a non-empty string`));
    }
    const rawPages = m[inner];
    if (rawPages === undefined) {
      throw new Error(prefix(`${top}[${mi}] is missing "${inner}"`));
    }
    if (!Array.isArray(rawPages)) {
      throw new Error(prefix(`${top}[${mi}].${inner} must be an array`));
    }
    if (rawPages.length === 0) {
      throw new Error(prefix(`${top}[${mi}].${inner} must contain at least one page`));
    }

    const lessons: LessonMeta[] = [];
    for (let li = 0; li < rawPages.length; li++) {
      const les = rawPages[li];
      if (les === null || typeof les !== "object") {
        throw new Error(prefix(`${top}[${mi}].${inner}[${li}] must be an object`));
      }
      const l = les as Record<string, unknown>;
      if (typeof l.slug !== "string" || !l.slug.trim()) {
        throw new Error(
          prefix(`${top}[${mi}].${inner}[${li}].slug must be a non-empty string`)
        );
      }
      const lessonSlug = l.slug.trim();
      if (!isSafeSlug(lessonSlug)) {
        throw new Error(
          prefix(
            `${top}[${mi}].${inner}[${li}].slug has invalid format: ${JSON.stringify(lessonSlug)}`
          )
        );
      }
      if (typeof l.title !== "string" || !l.title.trim()) {
        throw new Error(
          prefix(`${top}[${mi}].${inner}[${li}].title must be a non-empty string`)
        );
      }
      lessons.push({ slug: lessonSlug, title: l.title.trim(), ...parseReleaseFields(l, `${top}[${mi}].${inner}[${li}]`) });
    }

    const moduleMeta: ModuleMeta = { slug: moduleSlug, title: m.title.trim(), lessons, ...parseReleaseFields(m, `${top}[${mi}]`) };
    if (m.date !== undefined) {
      // YAML parses unquoted 2027-01-10 as a Date; accept both forms.
      const date = m.date instanceof Date ? m.date.toISOString().slice(0, 10) : typeof m.date === "string" ? m.date.trim() : "";
      if (!isIsoCalendarDate(date)) {
        throw new Error(prefix(`${top}[${mi}].date must be a real date, YYYY-MM-DD`));
      }
      moduleMeta.date = date;
    }
    if (m.description !== undefined) {
      if (typeof m.description !== "string" || !m.description.trim()) {
        throw new Error(prefix(`${top}[${mi}].description must be a non-empty string`));
      }
      moduleMeta.description = m.description.trim();
    }
    if (m.video !== undefined) {
      const video = typeof m.video === "string" ? m.video.trim() : "";
      if (!isSafeSlug(video)) {
        throw new Error(prefix(`${top}[${mi}].video must be an asset id from videos.yaml`));
      }
      moduleMeta.video = video;
    }
    if (m.module !== undefined) {
      if (typeof m.module !== "string" || !m.module.trim()) {
        throw new Error(prefix(`${top}[${mi}].module must be a non-empty string (a heading that groups lessons)`));
      }
      moduleMeta.group = m.module.trim().slice(0, 120);
    }
    if (m.live !== undefined) moduleMeta.live = parseLiveSession(m.live, `${top}[${mi}].live`);
    modules.push(moduleMeta);
  }

  // `opensBeforeLive: 1h`: a lesson with a live session and no opensAt of its own opens that long
  // before the session starts. An explicit opensAt (or draft) on the lesson wins.
  if (o.opensBeforeLive !== undefined) {
    const lead = o.opensBeforeLive === 0 || o.opensBeforeLive === "0" ? 0 : parseSessionDuration(o.opensBeforeLive);
    if (lead === null) throw new Error(prefix('"opensBeforeLive" must be like 1h, 30m or 0'));
    for (const mod of modules) {
      if (mod.live && mod.opensAt === undefined) mod.opensAt = new Date(mod.live.startMs - lead * 60_000).toISOString();
    }
  }

  const out: OfferingMeta = {
    title: o.title.trim(),
    format,
    modules,
  };

  if (typeof o.description === "string" && o.description.trim()) {
    out.description = o.description.trim();
  }
  if (typeof o.startDate === "string" && o.startDate.trim()) {
    out.startDate = o.startDate.trim();
  }
  if (typeof o.endDate === "string" && o.endDate.trim()) {
    out.endDate = o.endDate.trim();
  }
  if (typeof o.published === "boolean") {
    out.published = o.published;
  }
  if (o.liveReminders === true) out.liveReminders = true;
  if (typeof o.householdSeats === "number") out.householdSeats = o.householdSeats;
  const release = parseReleaseFields(o, "");
  if (release.draft) out.draft = true;
  if (release.opensAt) out.opensAt = release.opensAt;
  if (o.telegram !== undefined) out.telegram = { chatId: parseTelegramChatId((o.telegram as Record<string, unknown>).chatId)! };
  if (o.salesPage !== undefined) {
    const sp = o.salesPage as Record<string, unknown>;
    out.salesPage = { site: String(sp.site).trim(), page: typeof sp.page === "string" ? sp.page.trim() : "index" };
  }
  if (o.messenger !== undefined) out.messenger = parseMessengerLink(o.messenger)!;
  if (typeof o.visibility === "string" && VISIBILITIES.has(o.visibility.trim() as OfferingVisibility)) {
    out.visibility = o.visibility.trim() as OfferingVisibility;
  }
  if (typeof o.coverImage === "string" && o.coverImage.trim()) {
    out.coverImage = o.coverImage.trim();
  }

  if (o.enrollment !== undefined) {
    out.enrollment = parseEnrollment(o.enrollment);
  }
  if (o.help !== undefined && o.help !== null) out.help = parseHelpRouting(o.help, prefix);
  if (o.access !== undefined) {
    if (o.access === null || typeof o.access !== "object" || Array.isArray(o.access)) {
      throw new Error(prefix("access must be a mapping, e.g. access: { course: 3 months }"));
    }
    const a = o.access as Record<string, unknown>;
    const access: NonNullable<OfferingMeta["access"]> = {};
    if (a.course !== undefined) {
      const course = parseDuration(a.course);
      if (!course) throw new Error(prefix('access.course must be a length like "3 months", "90 days" or "1 year"'));
      access.course = course;
    }
    if (a.recordings !== undefined) {
      const recordings = parseDuration(a.recordings);
      if (!recordings) throw new Error(prefix('access.recordings must be a length like "4 months", "90 days" or "6 weeks"'));
      access.recordings = recordings;
    }
    if (a.from !== undefined) {
      if (typeof a.from !== "string" || !RECORDINGS_FROM.has(a.from.trim() as RecordingsFrom)) {
        throw new Error(prefix("access.from must be start, end, joined or later-of-end-or-joined"));
      }
      if (!access.recordings) throw new Error(prefix("access.from needs access.recordings (how long recordings stay open)"));
      access.from = a.from.trim() as RecordingsFrom;
    }
    if (access.from === "start") {
      const awaitingSchedule = !out.startDate && out.enrollment?.status === "waitlist";
      if (!awaitingSchedule && (!out.startDate || !isIsoCalendarDate(out.startDate))) {
        throw new Error(prefix("access.recordings counted from the course's start needs startDate as YYYY-MM-DD"));
      }
    } else if (access.recordings && access.from !== "joined" && !(out.endDate && isIsoCalendarDate(out.endDate))) {
      throw new Error(prefix(`access.recordings counted from the course's end needs endDate as YYYY-MM-DD (or access.from: joined)`));
    }
    if (Object.keys(access).length) out.access = access;
  }

  return out;
}

export function loadOffering(offeringSlug: string): OfferingMeta {
  assertSafeSlug("offeringSlug", offeringSlug);
  const dir = offeringDir(offeringSlug);
  if (!dir) {
    throw new Error(`Offering not found: ${offeringSlug} (no configured source has it)`);
  }
  const raw = yaml.parse(readContentFile(path.join(/*turbopackIgnore: true*/ dir, "offering.yaml")));
  return validateOfferingContent(raw);
}

/** Treat missing visibility as private (safest default). */
export function effectiveOfferingVisibility(meta: OfferingMeta): OfferingVisibility {
  return meta.visibility ?? "private";
}

/** Whether the offering as a whole is open now (not `draft`, past its `opensAt`), #73. */
export function offeringReleased(meta: Pick<OfferingMeta, "draft" | "opensAt">, nowMs: number = Date.now()): boolean {
  return releaseState({}, { draft: meta.draft, opensAt: meta.opensAt }, nowMs).state === "open";
}

/** The landing's visibility allows a page at all (public or unlisted), whether or not it's open yet. */
export function hasOfferingLanding(meta: OfferingMeta): boolean {
  const v = effectiveOfferingVisibility(meta);
  return v === "public" || v === "unlisted";
}

/**
 * Whether `/p/[offeringSlug]` renders for everyone: public or unlisted, and open. Owners and editors
 * also see the landing of a draft or scheduled offering (see the page), never through this.
 */
export function isPublicOfferingLanding(meta: OfferingMeta, nowMs: number = Date.now()): boolean {
  return hasOfferingLanding(meta) && offeringReleased(meta, nowMs);
}

/** Offering slugs (folders with `offering.yaml`) across the public and private content roots. */
export function listOfferingSlugs(): string[] {
  return listCollectionSlugs("offerings");
}

export type LessonNavItem = {
  moduleSlug: string;
  lessonSlug: string;
  title: string;
};

export function getOrderedLessons(offering: OfferingMeta): LessonNavItem[] {
  const items: LessonNavItem[] = [];
  for (const mod of offering.modules) {
    for (const les of mod.lessons) {
      items.push({
        moduleSlug: mod.slug,
        lessonSlug: les.slug,
        title: les.title,
      });
    }
  }
  return items;
}

export function getLessonNeighbors(
  offering: OfferingMeta,
  lessonSlug: string
): { prev: LessonNavItem | null; next: LessonNavItem | null } {
  const items = getOrderedLessons(offering);
  const idx = items.findIndex((i) => i.lessonSlug === lessonSlug);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? items[idx - 1]! : null,
    next: idx < items.length - 1 ? items[idx + 1]! : null,
  };
}

export function findLessonMeta(
  offering: OfferingMeta,
  lessonSlug: string
): (LessonMeta & { moduleSlug: string }) | null {
  for (const mod of offering.modules) {
    const lesson = mod.lessons.find((l) => l.slug === lessonSlug);
    if (lesson) return { ...lesson, moduleSlug: mod.slug };
  }
  return null;
}

export function getLessonFilePath(
  offeringSlug: string,
  moduleSlug: string,
  lessonSlug: string
): string {
  const dir = offeringDir(offeringSlug);
  if (!dir) {
    throw new Error(`Offering not found: ${offeringSlug} (no configured source has it)`);
  }
  return path.join(/*turbopackIgnore: true*/ dir, moduleSlug, `${lessonSlug}.mdx`);
}

export function loadLessonSource(
  offeringSlug: string,
  moduleSlug: string,
  lessonSlug: string
): string {
  assertSafeSlug("offeringSlug", offeringSlug);
  assertSafeSlug("moduleSlug", moduleSlug);
  assertSafeSlug("lessonSlug", lessonSlug);
  const filePath = getLessonFilePath(offeringSlug, moduleSlug, lessonSlug);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Lesson file missing: ${filePath}`);
  }
  return readContentFile(filePath);
}

/** The module (live lesson) a page belongs to, and whether the page is that module's first. */
export function findLessonModule(
  offering: OfferingMeta,
  lessonSlug: string
): { module: ModuleMeta; index: number; isFirstPage: boolean } | null {
  for (let index = 0; index < offering.modules.length; index++) {
    const mod = offering.modules[index]!;
    const at = mod.lessons.findIndex((l) => l.slug === lessonSlug);
    if (at >= 0) return { module: mod, index, isFirstPage: at === 0 };
  }
  return null;
}

/** "3 lessons · 8 pages" (pages only when there are more pages than lessons). */
export function describeOfferingSize(offering: OfferingMeta): string {
  const lessons = offering.modules.length;
  const pages = offering.modules.reduce((n, m) => n + m.lessons.length, 0);
  const lessonPart = lessons === 1 ? "1 lesson" : `${lessons} lessons`;
  return pages > lessons ? `${lessonPart} · ${pages} pages` : lessonPart;
}

