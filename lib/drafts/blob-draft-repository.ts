import { del, get, head, list, put } from "@vercel/blob";
import { draftBlobPathname, tryParseDraftBlobPathname } from "@/lib/drafts/draft-target-path";
import { parseDraftMdxFile, serializeDraftMdxFile } from "@/lib/drafts/draft-frontmatter";
import { draftEmailBasenames, draftIsOwn } from "@/lib/drafts/email-filename";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";
import type { DraftDeletion, DraftRecord, DraftRepository, DraftStored, DraftTarget } from "@/lib/drafts/types";
import { normalizeEmail } from "@/lib/students";

/** Internal adapter so tests can mock blob SDK calls. */
export type BlobDraftSdk = {
  put: typeof put;
  get: typeof get;
  head: typeof head;
  del: typeof del;
  list: typeof list;
};

const defaultSdk: BlobDraftSdk = { put, get, head, del, list };

async function readableStreamToUtf8(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
    return out;
  } finally {
    reader.releaseLock();
  }
}

export class BlobDraftRepository implements DraftRepository {
  private readonly sdk: BlobDraftSdk;

  constructor(sdk: BlobDraftSdk = defaultSdk) {
    this.sdk = sdk;
  }

  private blobOptions() {
    return { token: process.env.BLOB_READ_WRITE_TOKEN };
  }

  /** Load raw MDX file bytes as UTF-8; hide blob transport inside this class. */
  private async loadDraftRawUtf8(pathname: string, fresh = false): Promise<string | null> {
    const opts = this.blobOptions();
    const got = await this.sdk.get(pathname, {
      access: "private",
      ...(fresh ? { useCache: false } : {}),
      ...opts,
    });
    if (!got || got.statusCode !== 200 || !got.stream) {
      return null;
    }
    try {
      return await readableStreamToUtf8(got.stream);
    } catch (e) {
      if (fresh) throw e; // the fallback below may answer from the cache
      try {
        const meta = await this.sdk.head(pathname, opts);
        const token = opts.token;
        const res = await fetch(meta.url, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return null;
        return await res.text();
      } catch {
        return null;
      }
    }
  }

  /** `fresh`: past the CDN cache, which may still hold the version before the last save. */
  private async readDraftAt(pathname: string, fresh = false): Promise<DraftStored | null> {
    const raw = await this.loadDraftRawUtf8(pathname, fresh);
    if (raw === null) return null;
    try {
      const { meta, body } = parseDraftMdxFile(raw);
      return {
        source: body,
        updatedAt: meta.updatedAt,
        updatedBy: meta.updatedBy,
        baseHash: meta.baseHash?.trim() ? meta.baseHash.trim() : null,
      };
    } catch {
      return null;
    }
  }

  /** This admin's draft under the old file name, if it is theirs (lib/drafts/email-filename.ts). */
  private async ownLegacyDraft(target: DraftTarget, adminEmail: string, fresh = false): Promise<DraftStored | null> {
    const legacy = await this.readDraftAt(draftBlobPathname(target, adminEmail, "legacy"), fresh);
    return legacy && draftIsOwn(legacy.updatedBy, adminEmail) ? legacy : null;
  }

  /** This admin's draft under the current file name; null when missing or written by someone else. */
  private async ownCurrentDraft(target: DraftTarget, adminEmail: string, fresh = false): Promise<DraftStored | null> {
    const d = await this.readDraftAt(draftBlobPathname(target, adminEmail), fresh);
    return d && draftIsOwn(d.updatedBy, adminEmail) ? d : null;
  }

  /** Refuses to overwrite or delete a file at this admin's current name that another admin wrote. */
  private async assertCurrentNotOthers(target: DraftTarget, adminEmail: string): Promise<void> {
    const d = await this.readDraftAt(draftBlobPathname(target, adminEmail));
    if (d && !draftIsOwn(d.updatedBy, adminEmail)) throw new Error("The draft at this path belongs to another admin.");
  }

  async getDraft(target: DraftTarget, adminEmail: string, opts: { fresh?: boolean } = {}): Promise<DraftStored | null> {
    if (opts.fresh) {
      try {
        // No draft there is an answer too: the cache may still hold one that was deleted.
        return (await this.ownCurrentDraft(target, adminEmail, true)) ?? (await this.ownLegacyDraft(target, adminEmail, true));
      } catch {
        // Reading past the cache failed; the usual way may still work.
      }
    }
    return (await this.ownCurrentDraft(target, adminEmail)) ?? (await this.ownLegacyDraft(target, adminEmail));
  }

  async saveDraft(
    target: DraftTarget,
    adminEmail: string,
    source: string,
    publishedSourceBody: string
  ): Promise<void> {
    const norm = normalizeEmail(adminEmail);
    const pathname = draftBlobPathname(target, adminEmail);

    await this.assertCurrentNotOthers(target, adminEmail);
    let baseHash = hashPublishedMdxSource(publishedSourceBody);
    // Past the cache: a draft that was just discarded or published must not pass on its base hash.
    const existing = await this.getDraft(target, adminEmail, { fresh: true });
    if (existing?.baseHash?.trim()) {
      baseHash = existing.baseHash.trim();
    }

    const iso = new Date().toISOString();
    const file = serializeDraftMdxFile(
      {
        updatedAt: iso,
        updatedBy: norm,
        baseHash,
      },
      source
    );

    await this.sdk.put(pathname, file, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "text/markdown",
      ...this.blobOptions(),
    });
    await this.deleteOwnLegacy(target, adminEmail);
  }

  /** Removes this admin's draft under the old file name (never another admin's). */
  private async deleteOwnLegacy(target: DraftTarget, adminEmail: string): Promise<void> {
    if (await this.ownLegacyDraft(target, adminEmail)) await this.sdk.del(draftBlobPathname(target, adminEmail, "legacy"), this.blobOptions());
  }

  async deleteDraft(target: DraftTarget, adminEmail: string, onlySourceHash?: string): Promise<DraftDeletion> {
    const current = await this.ownCurrentDraft(target, adminEmail, onlySourceHash !== undefined);
    if (onlySourceHash !== undefined) {
      const stored = current ?? (await this.ownLegacyDraft(target, adminEmail, true));
      if (!stored) return "deleted";
      if (hashPublishedMdxSource(stored.source) !== onlySourceHash) return "kept-newer";
    }
    if (current) await this.sdk.del(draftBlobPathname(target, adminEmail), this.blobOptions());
    await this.deleteOwnLegacy(target, adminEmail);
    return "deleted";
  }

  private async listAllWithPrefix(prefix: string): Promise<Array<{ pathname: string }>> {
    const blobs: Array<{ pathname: string }> = [];
    let cursor: string | undefined;
    const opts = this.blobOptions();
    for (;;) {
      const page = await this.sdk.list({
        prefix,
        cursor,
        ...opts,
      });
      for (const b of page.blobs) {
        blobs.push({ pathname: b.pathname });
      }
      if (!page.hasMore || !page.cursor) break;
      cursor = page.cursor;
    }
    return blobs;
  }

  async listDraftsForAdmin(adminEmail: string): Promise<DraftRecord[]> {
    let names: { current: string; legacy: string };
    try {
      names = draftEmailBasenames(adminEmail);
    } catch {
      return [];
    }

    const all = [...(await this.listAllWithPrefix("drafts/offerings/")), ...(await this.listAllWithPrefix("drafts/sites/"))];
    const byTarget = new Map<string, DraftRecord>();

    // Current names first, then old names; only drafts this admin wrote.
    for (const which of ["current", "legacy"] as const) {
      const suffix = `/${names[which]}.mdx`;
      for (const { pathname } of all.filter((p) => p.pathname.endsWith(suffix))) {
        const draftTarget = tryParseDraftBlobPathname(pathname);
        if (!draftTarget) continue;
        const k = `${draftTarget.kind}:${draftTarget.parentSlug}:${draftTarget.pageOrLessonSlug}`;
        if (byTarget.has(k)) continue;
        const stored = await this.readDraftAt(pathname);
        if (!stored || !draftIsOwn(stored.updatedBy, adminEmail)) continue;
        byTarget.set(k, { ...draftTarget, ...stored });
      }
    }

    const out = [...byTarget.values()];
    out.sort((a, b) => {
      const ak = `${a.kind}:${a.parentSlug}:${a.pageOrLessonSlug}`;
      const bk = `${b.kind}:${b.parentSlug}:${b.pageOrLessonSlug}`;
      return ak.localeCompare(bk);
    });

    return out;
  }
}
