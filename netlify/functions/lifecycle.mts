// Netlify scheduled function: every 15 minutes, send the guest stay messages that are due
// (/api/cron/lifecycle: booked, directions, breakfast, checkout, thanks; UTC = Ghana time).
// Those are WhatsApp messages TO GUESTS, so this is OFF until LIFECYCLE_CRON_ENABLED=true
// is set in Netlify (the route checks the same flag). Auth: Bearer $CRON_SECRET.

export default async function lifecycle(): Promise<Response> {
  if (process.env.LIFECYCLE_CRON_ENABLED !== "true") {
    console.log("[lifecycle] disabled (LIFECYCLE_CRON_ENABLED is not true); nothing sent");
    return new Response(null, { status: 200 });
  }
  const base = process.env.BOOKING_SYNC_URL || process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.error("[lifecycle] URL and CRON_SECRET must be set");
    return new Response("not configured", { status: 500 });
  }

  const res = await fetch(new URL("/api/cron/lifecycle", base), {
    method: "GET",
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(25_000),
  });
  const body = await res.text();
  console.log("[lifecycle]", res.status, body.slice(0, 500));
  return new Response(null, { status: res.ok ? 200 : 502 });
}

export const config = {
  schedule: "*/15 * * * *",
};
