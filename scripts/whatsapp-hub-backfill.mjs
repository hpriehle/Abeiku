// Post one hotel's stored WhatsApp messages to Siteboard, oldest first. Safe to run again: the
// hub ignores ids it has. Only counts unless --send is given. Prints counts, no guest data.
//
//   node --env-file=<env file> scripts/whatsapp-hub-backfill.mjs --hotel aracuya [--since 2026-12-22] [--dry-run | --send]
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HUB_INGEST_TOKEN, HUB_LEAD_SITES.

import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runnerImport } from "vite";

const { values } = parseArgs({
  options: {
    hotel: { type: "string" },
    since: { type: "string", default: "2026-12-22" },
    "dry-run": { type: "boolean" },
    send: { type: "boolean", default: false },
  },
});
if (!values.hotel || Number.isNaN(Date.parse(values.since)) || (values.send && values["dry-run"])) {
  console.error("Usage: whatsapp-hub-backfill.mjs --hotel <slug> [--since YYYY-MM-DD] [--dry-run | --send]");
  process.exit(1);
}

const src = fileURLToPath(new URL("../src", import.meta.url));
const { module } = await runnerImport(`${src}/lib/whatsapp/hub-sync.ts`, {
  configFile: false,
  logLevel: "error",
  resolve: { alias: { "@": src } },
});
try {
  const counts = await module.backfillHub(values.hotel, new Date(values.since).toISOString(), values.send);
  console.log(values.send ? "sent:" : "dry run, nothing sent:", JSON.stringify(counts));
} catch (err) {
  console.error(`stopped: ${err.message}. Run it again to continue; repeats are ignored.`);
  process.exit(1);
}
