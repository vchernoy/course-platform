/** A fake GitHub in which `repo` is private; every other request goes to `rest` (lib/enrollment-writer.ts asks before each write). */
export function withPrivateRepo(rest: typeof fetch, repo = "acme/users"): typeof fetch {
  return (async (url: string, init?: RequestInit) =>
    url === `https://api.github.com/repos/${repo}` ? Response.json({ private: true }) : rest(url, init)) as unknown as typeof fetch;
}
