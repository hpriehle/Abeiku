// Netlify scheduled function: every 5 minutes, send Siteboard the WhatsApp messages and
// statuses still waiting (docs/whatsapp-hub-sync.md). OFF until WHATSAPP_HUB_SYNC_HOTELS is
// set. The work happens in the Next route /api/cron/whatsapp-hub-sync (Bearer $CRON_SECRET),
// which also raises the ops alert.

export default async function whatsappHubSync(): Promise<Response> {
  if (!process.env.WHATSAPP_HUB_SYNC_HOTELS) return new Response(null, { status: 200 });
  const base = process.env.BOOKING_SYNC_URL || process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.error("[whatsapp-hub-sync] URL and CRON_SECRET must be set");
    return new Response("not configured", { status: 500 });
  }

  const res = await fetch(new URL("/api/cron/whatsapp-hub-sync", base), {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(25_000),
  });
  // The route returns counts only (no guest data).
  console.log("[whatsapp-hub-sync]", res.status, (await res.text()).slice(0, 500));
  return new Response(null, { status: res.ok ? 200 : 502 });
}

export const config = {
  schedule: "*/5 * * * *",
};
