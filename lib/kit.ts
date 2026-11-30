/**
 * Kit (formerly ConvertKit) API v4: the email list for announcements of new classes. The platform
 * adds people to the customer's Kit account and tags them; the owner writes and sends broadcasts in
 * Kit. Server-only. The API key comes from the environment, per customer:
 *
 *   KIT_API_KEY_<CUSTOMER>   e.g. KIT_API_KEY_VCHERNOY (Kit → Settings → Developer → V4 API key)
 *
 * Without a key every call is a no-op that reports "disabled", so the site works unchanged.
 */
export const KIT_API_BASE = "https://api.kit.com/v4";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

export function kitKeyEnvName(customer: string): string {
  return `KIT_API_KEY_${customer.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

export function kitApiKey(customer: string, env: Env = process.env): string | undefined {
  return env[kitKeyEnvName(customer)]?.trim() || undefined;
}

/** Tag names the platform uses, readable in Kit. */
export const kitTags = {
  /** Asked to hear about the next class of this offering (or of anything, with "all"). */
  interested: (topic: string) => `interested: ${topic}`,
  /** Bought this offering on the platform. */
  student: (offeringSlug: string) => `student: ${offeringSlug}`,
  /** Past students imported from the previous platform. */
  pastStudents: (source: string) => `past students: ${source}`,
};

export type KitResult = "ok" | "skipped" | "disabled";

export class KitClient {
  private tagIds = new Map<string, number>();
  private tagsLoaded = false;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: Fetch = fetch
  ) {}

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchImpl(`${KIT_API_BASE}${path}`, {
      method,
      headers: { "X-Kit-Api-Key": this.apiKey, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      // No email in errors or logs: the status and the API path only.
      throw new Error(`Kit ${method} ${path.replace(/\?.*$/, "")} failed (HTTP ${res.status})`);
    }
    return res.status === 204 ? null : res.json();
  }

  /** Adds the subscriber, or updates an existing one (Kit's create is an upsert); active, no confirmation email. */
  async upsertSubscriber(email: string, firstName?: string): Promise<void> {
    await this.call("POST", "/subscribers", { email_address: email, ...(firstName ? { first_name: firstName } : {}), state: "active" });
  }

  /** The id of a tag by name, creating it when missing; cached for this client. */
  async tagId(name: string): Promise<number> {
    const cached = this.tagIds.get(name);
    if (cached !== undefined) return cached;
    let after: string | null = null;
    for (let page = 0; !this.tagsLoaded && page < 20; page++) {
      const q: string = `/tags?per_page=1000${after ? `&after=${encodeURIComponent(after)}` : ""}`;
      const data = (await this.call("GET", q)) as { tags?: { id: number; name: string }[]; pagination?: { has_next_page?: boolean; end_cursor?: string } };
      for (const t of data.tags ?? []) this.tagIds.set(t.name, t.id);
      if (!data.pagination?.has_next_page || !data.pagination.end_cursor) {
        this.tagsLoaded = true;
        break;
      }
      after = data.pagination.end_cursor;
    }
    const found = this.tagIds.get(name);
    if (found !== undefined) return found;
    const created = (await this.call("POST", "/tags", { name })) as { tag?: { id: number } };
    if (typeof created.tag?.id !== "number") throw new Error("Kit POST /tags returned no tag id");
    this.tagIds.set(name, created.tag.id);
    return created.tag.id;
  }

  /** The subscriber's state in Kit ("active", "cancelled", "bounced", "complained", …), or null when unknown. */
  async subscriberState(email: string): Promise<string | null> {
    const data = (await this.call("GET", `/subscribers?email_address=${encodeURIComponent(email)}&status=all`)) as { subscribers?: { state?: string }[] };
    return data.subscribers?.[0]?.state ?? null;
  }

  /**
   * Adds the subscriber (if new) and the tags. With `respectUnsubscribe`, someone who unsubscribed,
   * bounced or complained is left alone ("skipped"): only their own new sign-up may bring them back.
   */
  async subscribe(email: string, tags: readonly string[], firstName?: string, opts: { respectUnsubscribe?: boolean } = {}): Promise<"ok" | "skipped"> {
    if (opts.respectUnsubscribe) {
      const state = await this.subscriberState(email);
      if (state && state !== "active" && state !== "inactive") return "skipped";
    }
    await this.upsertSubscriber(email, firstName);
    for (const name of tags) {
      const id = await this.tagId(name);
      await this.call("POST", `/tags/${id}/subscribers`, { email_address: email });
    }
    return "ok";
  }
}

/** Subscribes through the customer's Kit account; "disabled" when the customer has no Kit key. */
export async function kitSubscribe(
  customer: string,
  email: string,
  tags: readonly string[],
  opts: { firstName?: string; respectUnsubscribe?: boolean; env?: Env; fetch?: Fetch } = {}
): Promise<KitResult> {
  const key = kitApiKey(customer, opts.env);
  if (!key) return "disabled";
  return new KitClient(key, opts.fetch).subscribe(email, tags, opts.firstName, { respectUnsubscribe: opts.respectUnsubscribe });
}
