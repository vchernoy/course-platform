import assert from "node:assert/strict";
import { ZoomClient } from "../lib/zoom";

export type Reg = { id: string; email: string; join_url: string; status: "approved" | "pending" | "denied" | "cancelled" };

type FakeOptions = {
  duplicateIs400?: boolean;
  customer?: string;
  /** Registrants per page of a list (default: all on one page). */
  pageSize?: number;
  /** Zoom lists a cancelled registration as denied, under the same id. */
  cancelledAreDenied?: boolean;
  /** Zoom refuses to register someone whose registration was cancelled, and shows them in no list. */
  cancelledCantRegister?: boolean;
  /** The HTTP status a call fails with (by the text it is recorded as), or null. */
  fail?: (call: string) => number | null;
};

/** A fake Zoom: token endpoint, registrant list/create/status. Records each call (method + path). */
export function fakeZoom(initial: Reg[] = [], opts: FakeOptions = {}) {
  const regs = [...initial];
  const calls: string[] = [];
  let n = 0;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.searchParams.get("status") ? `?${url.searchParams.get("status")}` : ""}`);
    const page = Number(url.searchParams.get("next_page_token") || 0);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.hostname === "zoom.us") return json({ access_token: "tok", expires_in: 3600 });
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer tok");
    const m = /^\/v2\/meetings\/(\d+)\/registrants(\/status)?$/.exec(url.pathname);
    assert.ok(m, url.pathname);
    const failure = opts.fail?.(calls.at(-1)!);
    if (failure) return json({}, failure);
    if (method === "GET") {
      const all = regs.filter((r) => r.status === url.searchParams.get("status"));
      const size = opts.pageSize ?? Math.max(all.length, 1);
      return json({ registrants: all.slice(page * size, (page + 1) * size), next_page_token: (page + 1) * size < all.length ? String(page + 1) : "" });
    }
    const body = JSON.parse(String(init?.body));
    if (m[2]) {
      for (const x of body.registrants) {
        const r = regs.find((y) => y.id === x.id)!;
        r.status = body.action === "approve" ? "approved" : body.action === "cancel" && !opts.cancelledAreDenied ? "cancelled" : "denied";
      }
      return new Response(null, { status: 204 });
    }
    const dup = regs.find((r) => r.email.toLowerCase() === body.email.toLowerCase() && r.status !== "cancelled");
    if (dup && opts.duplicateIs400) return json({ code: 3027, message: "already registered" }, 400);
    if (!dup && opts.cancelledCantRegister && regs.some((r) => r.email.toLowerCase() === body.email.toLowerCase())) {
      return json({ code: 3072, message: "registration refused" }, 400);
    }
    const r: Reg = dup ?? { id: `r${++n}`, email: body.email, join_url: `https://zoom.us/w/1?tk=${n}`, status: "pending" };
    if (!dup) regs.push(r);
    return json({ registrant_id: r.id, join_url: r.join_url }, 201);
  }) as typeof fetch;
  return { regs, calls, fetch: f, api: new ZoomClient(opts.customer ?? "acme", { accountId: "a", clientId: "c", clientSecret: "s" }, f) };
}
