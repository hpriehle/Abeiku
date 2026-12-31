// POST /api/cron/guest-alerts: send the manager the WhatsApp alerts about booked guests that are due
// (src/lib/guest-requests/alerts.ts). Called every minute by netlify/functions/guest-alerts.mts.
// Auth: Authorization: Bearer $CRON_SECRET.

import { NextRequest, NextResponse } from "next/server";
import { isMissingSchema } from "@/lib/db/hotel-feeds";
import { sendDueAlerts } from "@/lib/guest-requests/alerts";
import { opsAlert } from "@/lib/ops/alerts";
import { isAuthorized } from "@/lib/partner/booking-report";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!isAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await sendDueAlerts()) });
  } catch (err) {
    // Before docs/go-live-bot-people.sql ran there is nothing to send.
    if (isMissingSchema(err)) return NextResponse.json({ ok: true, skipped: "run docs/go-live-bot-people.sql" });
    await opsAlert("guest-alerts", "WhatsApp alerts about booked guests are not being sent; they stay queued and are tried again every minute", err);
    return NextResponse.json({ ok: false }, { status: 502 });
  }
}
