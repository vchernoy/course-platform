import { headers } from "next/headers";

/**
 * The origin of the current request (https://activepress.app, a preview URL, or localhost), for
 * absolute links a page hands to other apps, such as calendar entries. Server components only.
 */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto.split(",")[0]!.trim()}://${host.split(",")[0]!.trim()}`;
}
