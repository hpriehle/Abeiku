// POST /api/cron/whatsapp-hub-sync — send Siteboard the WhatsApp messages and statuses it
// didn't get right away (docs/whatsapp-hub-sync.md). Called every 5 minutes by
// netlify/functions/whatsapp-hub-sync.mts. Auth: Authorization: Bearer $CRON_SECRET.

import { NextRequest, NextResponse } from "next/server";
import { isAuthorized } from "@/lib/partner/booking-report";
import { drainHubOutbox, queueRecentMessages } from "@/lib/whatsapp/hub-sync";
import { opsAlert } from "@/lib/ops/alerts";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!isAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  await queueRecentMessages();
  const result = await drainHubOutbox();
  if (result.error) await opsAlert("whatsapp-hub-sync", "WhatsApp messages are not reaching Siteboard; they stay queued and are tried again every 5 minutes", result.error);
  return NextResponse.json({ ok: !result.error, ...result }, { status: result.error ? 502 : 200 });
}
