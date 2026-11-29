import fs from "fs";
import path from "path";
import { enrollmentRecordPath, serializeEnrollmentRecord, validateEnrollmentRecord, type EnrollmentRecord } from "@/lib/enrollment-records";
import { enrollmentsSource, sourceRootDir, type SourceSpec } from "@/lib/sources";

type Fetch = typeof fetch;

/**
 * True when a paid checkout for this customer could be recorded: an enrollments target exists and,
 * for a GitHub target, its write token is set. Checked before showing "Pay & enroll" and before
 * creating a Stripe session, so nobody is charged when the record could not be written.
 */
export function enrollmentsWritable(
  customer: string,
  env: Record<string, string | undefined> = process.env,
  projectRoot: string = process.cwd()
): boolean {
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) return false;
  if (source.type === "dir") return true;
  const tokenEnv = source.enrollments?.tokenEnv;
  return Boolean(tokenEnv && env[tokenEnv]?.trim());
}

/**
 * Writes one enrollment record to the customer's enrollments source (`enrollments:` in
 * sources.yaml). Never overwrites: a record that already exists (a Stripe retry of the same
 * checkout) is reported as "exists". The new file goes live with the next deploy of the site.
 */
export async function writeEnrollmentRecord(
  customer: string,
  record: EnrollmentRecord,
  deps: { fetch?: Fetch; env?: Record<string, string | undefined>; projectRoot?: string } = {}
): Promise<"created" | "exists"> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  validateEnrollmentRecord(record);
  const relative = enrollmentRecordPath(record);
  const body = serializeEnrollmentRecord(record);

  if (source.type === "dir") return writeToFolder(projectRoot, customer, source, relative, body);
  return writeToGitHub(source, relative, body, record, deps.fetch ?? fetch, deps.env ?? process.env);
}

function writeToFolder(projectRoot: string, customer: string, source: SourceSpec, relative: string, body: string): "created" | "exists" {
  const file = path.join(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source), relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(/*turbopackIgnore: true*/ file, body, { flag: "wx" });
    return "created";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return "exists";
    throw e;
  }
}

async function writeToGitHub(
  source: Extract<SourceSpec, { type: "github" }>,
  relative: string,
  body: string,
  record: EnrollmentRecord,
  fetchImpl: Fetch,
  env: Record<string, string | undefined>
): Promise<"created" | "exists"> {
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
  const repoPath = source.path ? `${source.path}/${relative}` : relative;
  const url = `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
      "user-agent": "course-platform",
    },
    body: JSON.stringify({
      // No email or name in the commit message: repositories (and their history) may be shared.
      message: `Enroll in ${record.offering} (Stripe ${record.stripeSession})`,
      content: Buffer.from(body, "utf8").toString("base64"),
      ...(source.ref ? { branch: source.ref } : {}),
    }),
  });
  if (res.status === 201) return "created";
  // Creating a file that already exists (no sha given) is refused with 422: a retry of the same checkout.
  if (res.status === 422) {
    const exists = await fetchImpl(`${url}${source.ref ? `?ref=${encodeURIComponent(source.ref)}` : ""}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "course-platform" },
    });
    if (exists.status === 200) return "exists";
  }
  throw new Error(`GitHub refused the enrollment record for ${source.repo} (HTTP ${res.status})`);
}
