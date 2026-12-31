// Netlify scheduled function: every minute, send the manager's WhatsApp alerts about booked guests
// that have waited 2 minutes (/api/cron/guest-alerts). Requests only exist while the WhatsApp bot is
// on, so with the bot off this finds nothing. Auth: Bearer $CRON_SECRET.

export default async function guestAlerts(): Promise<Response> {
  const base = process.env.BOOKING_SYNC_URL || process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.error("[guest-alerts] URL and CRON_SECRET must be set");
    return new Response("not configured", { status: 500 });
  }

  const res = await fetch(new URL("/api/cron/guest-alerts", base), {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(25_000),
  });
  // The route returns counts only (no guest data).
  console.log("[guest-alerts]", res.status, (await res.text()).slice(0, 500));
  return new Response(null, { status: res.ok ? 200 : 502 });
}

export const config = {
  schedule: "* * * * *",
};
