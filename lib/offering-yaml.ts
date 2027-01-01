/**
 * offering.yaml: what a course may say (OfferingMeta), and the check of a parsed file. Pure: the
 * file is read in lib/offerings.ts. The larger parts have a module each: lib/offering-lessons.ts,
 * offering-release.ts, offering-enrollment.ts, offering-access-length.ts and help-routing.ts.
 */
import { parseHelpRouting, type HelpRouting } from "@/lib/help-routing";
import { ACCESS_LENGTH_KEYS, parseAccessLength, type OfferingAccessLength } from "@/lib/offering-access-length";
import { ENROLLMENT_KEYS, parseEnrollment, type OfferingEnrollment } from "@/lib/offering-enrollment";
import { lessonKeys, outlineKeys, parseLessons, refuseRepeatedSlugs, type ModuleMeta } from "@/lib/offering-lessons";
import { parseReleaseFields } from "@/lib/offering-release";
import { isSafeSlug } from "@/lib/slug";
import { parseTelegramChatId } from "@/lib/telegram";
import { definedFields, parseMessenger, parseVisibility, requireRoot, requireTitle, type Visibility } from "@/lib/yaml-fields";
import { refuseUnknownKeys, type KnownKeys } from "@/lib/yaml-keys";

export type OfferingFormat = "course" | "webinar" | "workshop" | "mini-course";
const FORMATS = new Set<OfferingFormat>(["course", "webinar", "workshop", "mini-course"]);

export type OfferingVisibility = Visibility;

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
  access?: OfferingAccessLength;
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

const TELEGRAM_KEYS: KnownKeys<keyof NonNullable<OfferingMeta["telegram"]>> = { name: "a telegram", keys: { chatId: true } };

/** The course's own keys, without the list of its lessons. `help` and `salesPage` refuse unknown keys themselves. */
const COURSE_KEYS: KnownKeys<Exclude<keyof OfferingMeta, "modules"> | "opensBeforeLive">["keys"] = {
  title: true,
  format: true,
  description: true,
  startDate: true,
  endDate: true,
  visibility: true,
  draft: true,
  opensAt: true,
  published: true,
  coverImage: true,
  enrollment: ENROLLMENT_KEYS,
  access: ACCESS_LENGTH_KEYS,
  salesPage: true,
  householdSeats: true,
  liveReminders: true,
  opensBeforeLive: true,
  telegram: TELEGRAM_KEYS,
  help: true,
  messenger: true,
};

const FILE = "offering.yaml";

function prefix(msg: string) {
  return `${FILE}: ${msg}`;
}

/** Validates parsed YAML from `offering.yaml`. */
export function validateOfferingContent(raw: unknown): OfferingMeta {
  const o = requireRoot(raw, FILE);
  // The first problem is the one reported, so the fields are checked in this order.
  const title = requireTitle(o.title, FILE);
  const format = parseFormat(o);
  const description = parseOptionalText(o, "description");
  const startDate = parseOptionalText(o, "startDate");
  const endDate = parseOptionalText(o, "endDate");
  const published = parsePublished(o.published);
  const householdSeats = parseHouseholdSeats(o.householdSeats);
  const telegram = parseTelegram(o.telegram);
  const salesPage = parseSalesPage(o.salesPage);
  const messenger = parseMessenger(o.messenger, FILE);
  const liveReminders = parseLiveReminders(o.liveReminders);
  const visibility = parseVisibility(o.visibility, '"visibility"', FILE);
  const coverImage = parseOptionalText(o, "coverImage");
  const modules = parseLessons(o);
  const release = parseReleaseFields(o, "");
  const enrollment = parseEnrollment(o.enrollment);
  const help = o.help === undefined || o.help === null ? undefined : parseHelpRouting(o.help, prefix);
  const access = parseAccessLength(o.access, { startDate, endDate, enrollment });
  // Last, so that a file with a mistake above is refused with the same message as ever (#485).
  const spelling = outlineKeys(o);
  refuseUnknownKeys(o, { name: "a course", keys: { ...COURSE_KEYS, [spelling[0]]: lessonKeys(spelling) } }, FILE);
  refuseRepeatedSlugs(modules, spelling);
  // The keys stand in the order that a serialized course has them in.
  return definedFields<OfferingMeta>({
    title,
    format,
    modules,
    description,
    startDate,
    endDate,
    published,
    liveReminders,
    householdSeats,
    ...release,
    telegram,
    salesPage,
    messenger,
    visibility,
    coverImage,
    enrollment,
    help,
    access,
  });
}

function parseFormat(o: Record<string, unknown>): OfferingFormat {
  if (!("format" in o)) throw new Error(prefix('"format" is required'));
  if (typeof o.format !== "string" || !FORMATS.has(o.format.trim() as OfferingFormat)) {
    throw new Error(prefix(`"format" must be one of: course | webinar | workshop | mini-course`));
  }
  return o.format.trim() as OfferingFormat;
}

/** A plain text field: null or an empty text is the same as none. */
function parseOptionalText(o: Record<string, unknown>, key: "description" | "startDate" | "endDate" | "coverImage"): string | undefined {
  const value = o[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(prefix(`"${key}" must be a string when set`));
  return value.trim() || undefined;
}

function parsePublished(raw: unknown): boolean | undefined {
  if (raw !== undefined && typeof raw !== "boolean") throw new Error(prefix('"published" must be a boolean when set'));
  return raw;
}

function parseHouseholdSeats(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 10) {
    throw new Error(prefix('"householdSeats" must be a whole number from 0 to 10'));
  }
  return raw;
}

function parseTelegram(raw: unknown): OfferingMeta["telegram"] {
  if (raw === undefined) return undefined;
  const t = raw as Record<string, unknown> | null;
  const chatId = t && typeof t === "object" && !Array.isArray(t) ? parseTelegramChatId(t.chatId) : null;
  if (!chatId) throw new Error(prefix('"telegram" must be { chatId: -100… } (the group id the bot posts when it is made an admin)'));
  return { chatId };
}

function parseSalesPage(raw: unknown): OfferingSalesPage | undefined {
  if (raw === undefined) return undefined;
  const sp = raw as Record<string, unknown> | null;
  const bad = () => new Error(prefix('"salesPage" must be { site: <site slug>, page: <page slug> } (page defaults to index)'));
  if (!sp || typeof sp !== "object" || Array.isArray(sp)) throw bad();
  if (Object.keys(sp).some((k) => k !== "site" && k !== "page")) throw bad();
  const site = typeof sp.site === "string" ? sp.site.trim() : "";
  const page = sp.page === undefined ? "index" : typeof sp.page === "string" ? sp.page.trim() : "";
  if (!isSafeSlug(site) || (page !== "index" && !isSafeSlug(page))) throw bad();
  return { site, page };
}

/** Off unless it is true. */
function parseLiveReminders(raw: unknown): true | undefined {
  if (raw !== undefined && typeof raw !== "boolean") throw new Error(prefix('"liveReminders" must be true or false'));
  return raw || undefined;
}
