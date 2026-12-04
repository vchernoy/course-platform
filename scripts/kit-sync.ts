/**
 * Import into Kit (re-runnable) of the people who agreed to emails: buyers who ticked "email me about
 * future classes" (lib/kit-sync.ts). With --lists, also discount groups (e.g. past XL students) and
 * students.yaml rows: only after you've checked they agreed to emails and moved unsubscribes from
 * the old service into Kit as unsubscribed. Anyone not active in Kit (unsubscribed, bounced,
 * unconfirmed) is left alone.
 *
 *   npm run sync-sources            # fetch the customer's private repos (needs their read tokens)
 *   KIT_API_KEY_VCHERNOY=… npx tsx scripts/kit-sync.ts vchernoy [--lists] [--apply]
 *
 * Without --apply it only prints counts. Prints no email addresses. Paced for Kit's API limit.
 */
import { KitClient, kitApiKey, kitKeyEnvName } from "../lib/kit";
import { kitSyncPlan } from "../lib/kit-sync";

const PAUSE_MS = 600; // about 100 requests a minute, under Kit's 120/min for API keys

async function main() {
  const [customer, ...flags] = process.argv.slice(2);
  if (!customer || flags.some((f) => f !== "--apply" && f !== "--lists")) throw new Error("usage: tsx scripts/kit-sync.ts <customer> [--lists] [--apply]");
  const lists = flags.includes("--lists");
  const plan = kitSyncPlan(customer, { lists });
  const byTag = new Map<string, number>();
  for (const tags of plan.values()) for (const t of tags) byTag.set(t, (byTag.get(t) ?? 0) + 1);
  console.log(`${customer}: ${plan.size} people${lists ? " (with groups and students.yaml)" : " (buyers who asked for emails)"}`);
  for (const [t, n] of [...byTag].sort()) console.log(`  ${t}: ${n}`);
  if (!flags.includes("--apply")) {
    console.log("Dry run. Add --apply to send them to Kit.");
    return;
  }
  const key = kitApiKey(customer);
  if (!key) throw new Error(`${kitKeyEnvName(customer)} is not set`);
  const paced: typeof fetch = async (input, init) => {
    await new Promise((r) => setTimeout(r, PAUSE_MS));
    return fetch(input, init);
  };
  const kit = new KitClient(key, paced);
  let added = 0;
  let skipped = 0;
  let failed = 0;
  for (const [email, tags] of plan) {
    try {
      const r = await kit.subscribe(email, [...tags]);
      if (r === "not-active") skipped++;
      else added++;
    } catch (e) {
      failed++;
      console.error(`  failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if ((added + skipped + failed) % 50 === 0) console.log(`  … ${added + skipped + failed}/${plan.size}`);
  }
  console.log(`Done: ${added} added or updated, ${skipped} skipped (not active in Kit: unsubscribed, bounced or unconfirmed), ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
