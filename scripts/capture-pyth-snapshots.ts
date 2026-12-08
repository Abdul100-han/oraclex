/**
 * Capture raw Pyth Receiver push-account snapshots (OracleSnapshot JSONL: raw
 * bytes + owner + slot + observation time) over a time range, so in-window
 * evidence can be evaluated later by the deterministic engine. Read-only.
 *
 *   pnpm exec tsx scripts/capture-pyth-snapshots.ts <FEED_KEY> <fromUnix> <toUnix> <outFile> [intervalSec]
 *
 * Why: devnet push accounts are overwritten every few seconds; evidence for a
 * market's observation window exists only if someone captured it during the window.
 */
import dns from "node:dns";
import net from "node:net";

dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

import { appendFileSync } from "node:fs";

import { FEEDS, isFeedKey } from "../src/config/feeds";
import { captureSnapshot } from "../src/lib/oracle/pyth";
import { createDevnetContext } from "../src/lib/predict/client";

const [feedKey, fromS, toS, out, intervalS = "4"] = process.argv.slice(2);
if (!feedKey || !isFeedKey(feedKey) || !out) throw new Error("usage: <FEED_KEY> <fromUnix> <toUnix> <outFile> [intervalSec]");
const feed = FEEDS[feedKey];
const from = Number(fromS);
const to = Number(toS);
const interval = Number(intervalS) * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { connection } = createDevnetContext();
  while (Math.floor(Date.now() / 1000) < from) await sleep(1000);
  let last = "";
  let n = 0;
  while (Math.floor(Date.now() / 1000) <= to) {
    try {
      const s = await captureSnapshot(connection, feed);
      if (s.dataBase64 !== last) {
        appendFileSync(out, `${JSON.stringify(s)}\n`);
        n++;
      }
      last = s.dataBase64;
    } catch (e) {
      console.error(new Date().toISOString(), (e as Error).message);
    }
    await sleep(interval);
  }
  console.log(`capture done: ${n} distinct snapshots → ${out}`);
})();
