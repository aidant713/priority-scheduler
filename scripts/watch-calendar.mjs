#!/usr/bin/env node
/**
 * Local calendar watcher for Priority Scheduler.
 *
 * Polls /api/calendar/check on a timer so that when you add/edit/delete a REAL
 * event in Google Calendar, the app reshuffles your tasks around it. Uses zero
 * AI tokens — it's just a timed HTTP ping to your own running app, which does a
 * cheap incremental "what changed?" check against Google and only syncs when
 * something actually changed.
 *
 * Run it in its own terminal alongside `npm run dev`:
 *     npm run watch                # default: every 60s
 *     WATCH_INTERVAL_SECONDS=30 npm run watch
 *
 * Needs CRON_SECRET (and NEXT_PUBLIC_SITE_URL) in .env.local.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Minimal .env.local loader (KEY=VALUE, ignores comments/blank lines).
function loadEnv() {
  try {
    const raw = readFileSync(join(__dirname, "..", ".env.local"), "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!m) continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(m[1] in process.env)) process.env[m[1]] = val;
    }
  } catch {
    /* no .env.local — rely on the ambient environment */
  }
}
loadEnv();

const BASE = (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, "");
const SECRET = process.env.CRON_SECRET;
const INTERVAL = Math.max(10, Number(process.env.WATCH_INTERVAL_SECONDS || 60)) * 1000;

if (!SECRET) {
  console.error("✗ CRON_SECRET is not set. Add it to .env.local (any long random string) and to the app's env, then retry.");
  process.exit(1);
}

const stamp = () => new Date().toLocaleTimeString();
let running = false;

async function tick() {
  if (running) return; // never overlap ticks
  running = true;
  try {
    const res = await fetch(`${BASE}/api/calendar/check`, {
      method: "POST",
      headers: { "x-cron-secret": SECRET },
    });
    if (!res.ok) {
      console.warn(`[${stamp()}] check -> HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return;
    }
    const json = await res.json();
    if (json.synced > 0) {
      console.log(`[${stamp()}] change detected -> synced ${json.synced} user(s) ✓`);
    } else {
      console.log(`[${stamp()}] no change (checked ${json.checked})`);
    }
  } catch (e) {
    const code = e?.cause?.code || e?.code;
    if (code === "ECONNREFUSED") {
      console.warn(`[${stamp()}] app not reachable at ${BASE} — is \`npm run dev\` running? retrying next tick`);
    } else {
      console.warn(`[${stamp()}] check failed:`, e?.message || e);
    }
  } finally {
    running = false;
  }
}

console.log(`▶ Calendar watcher started — polling ${BASE}/api/calendar/check every ${INTERVAL / 1000}s`);
console.log("  (add a meeting in Google Calendar; tasks will reshuffle within one interval)");
tick();
const timer = setInterval(tick, INTERVAL);

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    clearInterval(timer);
    console.log("\n■ Calendar watcher stopped.");
    process.exit(0);
  });
}
