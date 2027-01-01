import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { type AddressInfo, createServer } from "node:net";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(__dirname, "../..");

/** Next's own mark for ".env files are loaded already". It isn't documented, so real-app.pw.ts checks that it works. */
export const NO_ENV_FILES = { __NEXT_PROCESSED_ENV: "true" };

export type RealApp = {
  url: string;
  /** Request headers that sign in `<name>@example.com`. */
  signedInAs: (name: string) => Record<string, string>;
  /** What the server printed. */
  output: () => string;
  stop: () => void;
};

/**
 * The production build as it is, started in a folder with only `files` (config/ and content/).
 *
 * Nothing in the app knows about the test. Who is signed in comes from Clerk's SDK, which here is told
 * to ask a stand-in for Clerk's server (CLERK_API_URL is a setting of the SDK). The stand-in knows one
 * public key, made for this run, and the test signs the session tokens with the private one. Production
 * asks Clerk itself and accepts only what Clerk signed.
 */
export async function startRealApp(files: Record<string, string>): Promise<RealApp> {
  if (!fs.existsSync(path.join(REPO, ".next/BUILD_ID"))) throw new Error("There is no production build: run `npm run build` first.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "real-app-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }

  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const clerk = http.createServer((request, response) => {
    const id = /^\/v1\/users\/(user_\w+)$/.exec(request.url ?? "")?.[1];
    const body =
      request.url === "/v1/jwks" ? { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", use: "sig", alg: "RS256" }] }
      : id ? clerkUser(id)
      : undefined;
    response.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? { errors: [] }));
  });
  await new Promise<void>((done) => clerk.listen(0, "127.0.0.1", done));

  const port = await freePort();
  // Not 127.0.0.1: every page that proxy.ts forwards then hangs (Next 16.5).
  const url = `http://localhost:${port}`;
  let printed = "";
  const app = spawn(process.execPath, [path.join(REPO, "node_modules/next/dist/bin/next"), "start", REPO, "-H", "localhost", "-p", String(port)], {
    cwd: dir, // lib/content-roots.ts and lib/sources.ts read the content from the working directory.
    // Only these: no real key of this computer, from its environment or its .env files, may be used.
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      NODE_ENV: "production",
      ...NO_ENV_FILES,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED: "1",
      CLERK_API_URL: `http://127.0.0.1:${(clerk.address() as AddressInfo).port}`,
      CLERK_SECRET_KEY: "sk_test_none",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`,
    },
  });
  for (const stream of [app.stdout, app.stderr]) stream.on("data", (text) => (printed += text));
  const stop = () => {
    app.kill("SIGKILL");
    clerk.close();
    clerk.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  for (const until = Date.now() + 20_000; ; await new Promise((next) => setTimeout(next, 100))) {
    // With a limit of its own: a server that accepts the request and never answers must not be waited for.
    if (await fetch(`${url}/robots.txt`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false)) break;
    if (app.exitCode === null && Date.now() < until) continue;
    stop();
    throw new Error(`The app did not start:\n${printed}`);
  }

  const signedInAs = (name: string) => {
    const now = Math.floor(Date.now() / 1000);
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    // `cat` is how Clerk marks a session token; without it the SDK takes the token for another kind.
    const head = part({ alg: "RS256", kid: "test", typ: "JWT", cat: "cl_B7d4PD111AAA" });
    const claims = part({ sub: `user_${name}`, sid: "sess_1", iss: "https://clerk.example.com", iat: now - 10, nbf: now - 10, exp: now + 3600 });
    return { authorization: `Bearer ${head}.${claims}.${sign("RSA-SHA256", Buffer.from(`${head}.${claims}`), privateKey).toString("base64url")}` };
  };
  return { url, signedInAs, output: () => printed, stop };
}

/** The account as Clerk's API gives it: one verified address. */
function clerkUser(id: string) {
  const email = { object: "email_address", id: "email_1", email_address: `${id.slice("user_".length)}@example.com`, verification: { status: "verified" }, linked_to: [] };
  const none = { phone_numbers: [], web3_wallets: [], external_accounts: [], public_metadata: {}, private_metadata: {}, unsafe_metadata: {} };
  return { object: "user", id, primary_email_address_id: email.id, email_addresses: [email], ...none };
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer().once("error", fail);
    probe.listen(0, "localhost", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
}
