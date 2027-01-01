import type { KnownKeys } from "@/lib/yaml-keys";

/**
 * Paid enrollment, `enrollment:` in offering.yaml, shown on the public page (/p/<slug>). Either:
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

/** The keys of `enrollment:`. */
export const ENROLLMENT_KEYS: KnownKeys<keyof OfferingEnrollment> = {
  name: "an enrollment",
  keys: { status: true, price: true, amount: true, currency: true, paymentUrl: true, waitlistUrl: true, note: true },
};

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

export function parseEnrollment(raw: unknown): OfferingEnrollment | undefined {
  if (raw === undefined) return undefined;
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
