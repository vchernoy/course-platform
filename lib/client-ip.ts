/** The client's address as the platform's proxy reports it (Vercel sets x-forwarded-for), for the daily limits. */
export function clientIp(h: Pick<Headers, "get">): string | null {
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || null;
}
