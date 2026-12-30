import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { supabase } from "@/lib/supabase/client";
import { GRAPH_BASE, graphFetch } from "@/lib/whatsapp/graph";
import { connectWhatsApp, type ConnectInput } from "@/lib/whatsapp/connect";

/**
 * POST /api/auth/whatsapp/callback
 *
 * Receives { code, phoneNumberId, wabaId, businessId, finishEvent, isOnBizApp, newNumber }
 * from the Embedded Signup (v5) frontend. The steps and the guard that keeps a WhatsApp
 * Business app number from being registered are in src/lib/whatsapp/connect.ts.
 */
export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const input = (await request.json()) as ConnectInput;

  const appId = process.env.WHATSAPP_APP_ID;
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appId || !appSecret) {
    console.error("Missing WHATSAPP_APP_ID or WHATSAPP_APP_SECRET");
    return NextResponse.json({ error: "WhatsApp not configured on this platform" }, { status: 500 });
  }

  try {
    const { status, body } = await connectWhatsApp(
      {
        hasHotelColumns: async (columns) =>
          !(await supabase.from("hotels").select(columns.join(",")).eq("id", session.hotelId).limit(1)).error,
        // Business integration system user tokens don't expire, so there's no long-lived exchange step.
        exchangeCode: async (code) => {
          const tokenUrl = new URL(`${GRAPH_BASE}/oauth/access_token`);
          tokenUrl.searchParams.set("client_id", appId);
          tokenUrl.searchParams.set("client_secret", appSecret);
          tokenUrl.searchParams.set("code", code);
          const tokenRes = await fetch(tokenUrl);
          if (!tokenRes.ok) {
            console.error("Token exchange failed:", await tokenRes.text());
            return null;
          }
          return ((await tokenRes.json()) as { access_token?: string }).access_token || null;
        },
        graph: graphFetch,
        currentNumber: async () => {
          const { data, error } = await supabase
            .from("hotels")
            .select("whatsapp_access_token,whatsapp_phone_number_id,whatsapp_display_phone")
            .eq("id", session.hotelId)
            .single();
          if (error) throw new Error(`hotel read failed: ${error.message}`);
          // Connected = has a token, as on the settings page.
          return data.whatsapp_access_token
            ? { phoneNumberId: data.whatsapp_phone_number_id, displayPhone: data.whatsapp_display_phone }
            : null;
        },
        usedByAnotherHotel: async (phoneNumberId, displayPhone) => {
          const match = [`whatsapp_phone_number_id.eq.${JSON.stringify(phoneNumberId)}`];
          if (displayPhone) match.push(`whatsapp_display_phone.eq.${JSON.stringify(displayPhone)}`);
          const { data, error } = await supabase
            .from("hotels").select("id").neq("id", session.hotelId).or(match.join(",")).limit(1);
          if (error) throw new Error(`number owner read failed: ${error.message}`);
          return data.length > 0;
        },
        saveHotel: async (values) =>
          (await supabase.from("hotels").update(values).eq("id", session.hotelId)).error?.message ?? null,
      },
      input,
    );
    return NextResponse.json(body, { status });
  } catch (error) {
    console.error("WhatsApp Embedded Signup callback error:", error);
    return NextResponse.json({ error: "Something went wrong in Abeiku and the number was not connected. Please try again." }, { status: 500 });
  }
}
