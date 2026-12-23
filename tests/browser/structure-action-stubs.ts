// The admin's structural edits (creating, hiding, deleting) in the browser harness: every call is
// recorded, and answers once the test calls finish() with what the server said.
import type { DraftMutationResult } from "../../lib/draft-action-result";

type Call = { action: string; args: unknown[] };
const w = window as unknown as { __calls: Call[]; __refreshed: number; finish: (r: DraftMutationResult | "throw") => void };
w.__calls = [];
w.__refreshed = 0;
export const record = (action: string) => (...args: unknown[]) => {
  w.__calls.push({ action, args });
  return new Promise<DraftMutationResult>((resolve, reject) => {
    w.finish = (r) => (r === "throw" ? reject(new Error("The connection was lost")) : resolve(r));
  });
};
export const createSitePageAction = record("create");
export const saveOutlineAction = record("outline");
export const useRouter = () => ({ refresh: () => void w.__refreshed++ });
