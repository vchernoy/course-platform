import fs from "fs";
import path from "path";
import { assertValidDraftTarget } from "@/lib/drafts/draft-target-path";
import { parseDraftMdxFile, serializeDraftMdxFile } from "@/lib/drafts/draft-frontmatter";
import { draftEmailBasenames, draftIsOwn } from "@/lib/drafts/email-filename";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";
import type { DraftDeletion, DraftRecord, DraftRepository, DraftStored, DraftTarget } from "@/lib/drafts/types";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

function assertValidPageOrLessonSlug(kind: DraftTarget["kind"], pageOrLessonSlug: string): void {
  if (kind === "sitePage") {
    if (pageOrLessonSlug !== "index" && !isSafeSlug(pageOrLessonSlug)) {
      throw new Error(`Invalid site page slug: ${JSON.stringify(pageOrLessonSlug)}`);
    }
    return;
  }
  if (!isSafeSlug(pageOrLessonSlug)) {
    throw new Error(`Invalid lesson slug: ${JSON.stringify(pageOrLessonSlug)}`);
  }
}

function ensureUnderDraftRoot(draftRootAbs: string, fileAbs: string): void {
  const rel = path.relative(draftRootAbs, fileAbs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Resolved draft path escapes draft root.");
  }
}

export class LocalFileDraftRepository implements DraftRepository {
  readonly draftRoot: string;

  constructor(draftRoot: string) {
    this.draftRoot = path.resolve(draftRoot);
  }

  private draftFilePath(target: DraftTarget, adminEmail: string, which: "current" | "legacy" = "current"): string {
    assertValidDraftTarget(target);
    const basename = `${draftEmailBasenames(adminEmail)[which]}.mdx`;
    const segment = target.kind === "offeringLesson" ? "offerings" : "sites";
    const fp = path.join(
      this.draftRoot,
      segment,
      target.parentSlug,
      target.pageOrLessonSlug,
      basename
    );
    const resolved = path.resolve(fp);
    ensureUnderDraftRoot(path.resolve(this.draftRoot), resolved);
    return resolved;
  }

  private readDraftAt(fp: string): DraftStored | null {
    if (!fs.existsSync(fp)) return null;
    const raw = fs.readFileSync(fp, "utf8");
    const { meta, body } = parseDraftMdxFile(raw);
    return {
      source: body,
      updatedAt: meta.updatedAt,
      updatedBy: meta.updatedBy,
      baseHash: meta.baseHash?.trim() ? meta.baseHash.trim() : null,
    };
  }

  /** Whether the file at `fp` is a draft another admin wrote (a corrupt or missing file is not). */
  private othersAt(fp: string, adminEmail: string): boolean {
    try {
      const d = this.readDraftAt(fp);
      return !!d && !draftIsOwn(d.updatedBy, adminEmail);
    } catch {
      return false;
    }
  }

  /** The old file name's path when the draft there is this admin's (lib/drafts/email-filename.ts). */
  private ownLegacyPath(target: DraftTarget, adminEmail: string): string | null {
    const fp = this.draftFilePath(target, adminEmail, "legacy");
    try {
      const d = this.readDraftAt(fp);
      return d && draftIsOwn(d.updatedBy, adminEmail) ? fp : null;
    } catch {
      return null;
    }
  }

  async getDraft(target: DraftTarget, adminEmail: string): Promise<DraftStored | null> {
    const current = this.readDraftAt(this.draftFilePath(target, adminEmail));
    if (current && draftIsOwn(current.updatedBy, adminEmail)) return current;
    const legacy = this.ownLegacyPath(target, adminEmail);
    return legacy ? this.readDraftAt(legacy) : null;
  }

  async saveDraft(
    target: DraftTarget,
    adminEmail: string,
    source: string,
    publishedSourceBody: string
  ): Promise<void> {
    const norm = normalizeEmail(adminEmail);
    const fp = this.draftFilePath(target, adminEmail);
    if (this.othersAt(fp, adminEmail)) throw new Error("The draft at this path belongs to another admin.");
    fs.mkdirSync(path.dirname(fp), { recursive: true });

    let baseHash = hashPublishedMdxSource(publishedSourceBody);
    try {
      const existing = await this.getDraft(target, adminEmail);
      if (existing?.baseHash?.trim()) baseHash = existing.baseHash.trim();
    } catch {
      /* new draft or corrupt file — keep computed baseHash */
    }
    const legacy = this.ownLegacyPath(target, adminEmail);

    const iso = new Date().toISOString();
    const file = serializeDraftMdxFile(
      {
        updatedAt: iso,
        updatedBy: norm,
        baseHash,
      },
      source
    );
    fs.writeFileSync(fp, file, "utf8");
    if (legacy) fs.rmSync(legacy, { force: true });
  }

  async deleteDraft(target: DraftTarget, adminEmail: string, onlySourceHash?: string): Promise<DraftDeletion> {
    if (onlySourceHash !== undefined) {
      const stored = await this.getDraft(target, adminEmail);
      if (!stored) return "deleted";
      if (hashPublishedMdxSource(stored.source) !== onlySourceHash) return "kept-newer";
    }
    const legacy = this.ownLegacyPath(target, adminEmail);
    const fp = this.draftFilePath(target, adminEmail);
    if (!this.othersAt(fp, adminEmail)) fs.rmSync(fp, { force: true });
    if (legacy) fs.rmSync(legacy, { force: true });
    return "deleted";
  }

  async listDraftsForAdmin(adminEmail: string): Promise<DraftRecord[]> {
    let names: { current: string; legacy: string };
    try {
      names = draftEmailBasenames(adminEmail);
    } catch {
      return [];
    }

    const out: DraftRecord[] = [];

    const scanBranch = (segment: "offerings" | "sites", kind: DraftTarget["kind"]) => {
      const branchRoot = path.join(this.draftRoot, segment);
      if (!fs.existsSync(branchRoot)) return;
      const parents = fs.readdirSync(branchRoot, { withFileTypes: true });
      for (const pEnt of parents) {
        if (!pEnt.isDirectory()) continue;
        const parentSlug = pEnt.name;
        if (!isSafeSlug(parentSlug)) continue;
        const parentPath = path.join(branchRoot, parentSlug);
        const children = fs.readdirSync(parentPath, { withFileTypes: true });
        for (const cEnt of children) {
          if (!cEnt.isDirectory()) continue;
          const pageOrLessonSlug = cEnt.name;
          try {
            assertValidPageOrLessonSlug(kind, pageOrLessonSlug);
          } catch {
            continue;
          }
          // The current file name, else this admin's draft under the old one.
          const isFile = (p: string) => fs.existsSync(p) && fs.statSync(p).isFile();
          const currentFp = path.join(parentPath, pageOrLessonSlug, `${names.current}.mdx`);
          const legacyFp = path.join(parentPath, pageOrLessonSlug, `${names.legacy}.mdx`);
          const fp = isFile(currentFp) ? currentFp : legacyFp;
          if (!isFile(fp)) continue;
          try {
            const raw = fs.readFileSync(fp, "utf8");
            const { meta, body } = parseDraftMdxFile(raw);
            if (!draftIsOwn(meta.updatedBy, adminEmail)) continue;
            const draftTarget: DraftTarget =
              kind === "offeringLesson"
                ? {
                    kind: "offeringLesson",
                    parentSlug,
                    pageOrLessonSlug,
                  }
                : {
                    kind: "sitePage",
                    parentSlug,
                    pageOrLessonSlug,
                  };
            out.push({
              ...draftTarget,
              source: body,
              updatedAt: meta.updatedAt,
              updatedBy: meta.updatedBy,
              baseHash: meta.baseHash?.trim() ? meta.baseHash.trim() : null,
            });
          } catch {
            /* skip corrupt draft files */
          }
        }
      }
    };

    scanBranch("offerings", "offeringLesson");
    scanBranch("sites", "sitePage");

    out.sort((a, b) => {
      const ak = `${a.kind}:${a.parentSlug}:${a.pageOrLessonSlug}`;
      const bk = `${b.kind}:${b.parentSlug}:${b.pageOrLessonSlug}`;
      return ak.localeCompare(bk);
    });

    return out;
  }
}
