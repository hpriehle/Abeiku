import { randomInt } from "crypto";
import type { graphFetch } from "./graph";

// Embedded Signup finish event of the WhatsApp Business app (coexistence) flow, the one with the QR step.
export const COEXISTENCE_FINISH = "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";

const BASE_COLUMNS = [
  "whatsapp_access_token",
  "whatsapp_phone_number_id",
  "whatsapp_waba_id",
  "whatsapp_display_phone",
  "updated_at",
];
const EXTRA_COLUMNS = ["whatsapp_is_on_biz_app", "whatsapp_business_id", "whatsapp_registration_pin"];

const NOT_CONNECTED = "WhatsApp was not connected and nothing was changed on your phone.";
const REDO =
  "Press Connect WhatsApp again, choose to connect your existing WhatsApp Business app number, and scan the QR code with that phone when asked.";

export interface ConnectInput {
  code?: string;
  phoneNumberId?: string;
  wabaId?: string;
  businessId?: string;
  /** Raw `event` of the WA_EMBEDDED_SIGNUP finish message. */
  finishEvent?: string;
  /** Raw is_on_biz_app from the browser; missing stays missing. */
  isOnBizApp?: unknown;
  /** The user ticked "this is a new number, not used in any WhatsApp app". */
  newNumber?: unknown;
}

export interface ConnectDeps {
  /** Dry read of these hotels columns: false when one is missing or the read fails. */
  hasHotelColumns(columns: string[]): Promise<boolean>;
  /** Exchanges the signup code for a business token; null on failure. */
  exchangeCode(code: string): Promise<string | null>;
  graph: typeof graphFetch;
  /** Saves on the hotel; returns an error message, or null on success. */
  saveHotel(values: Record<string, unknown>): Promise<string | null>;
}

interface GraphNumber {
  id: string;
  display_phone_number?: string;
  is_on_biz_app?: boolean;
  platform_type?: string;
}

/**
 * Connects a hotel's WhatsApp number after Embedded Signup (v5):
 *   1. dry check that hotels has the columns the save needs (before the one-time code is used)
 *   2. exchange the code for a business integration token
 *   3. ask Graph whether the number is on the WhatsApp Business app, and stop when a
 *      /register could hit a number that is (or may be) on the app: registering it for
 *      Cloud API can log the phone out of the app
 *   4. subscribe the WABA to our app (webhooks)
 *   5. /register only an explicitly chosen new number that Graph does not report on the app
 *   6. save on the hotel (retried once)
 *   7. coexistence: start the contacts + history sync Meta requires within 24 hours
 * The token is never logged or returned.
 */
export async function connectWhatsApp(
  deps: ConnectDeps,
  input: ConnectInput,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { code, wabaId, businessId } = input;
  const stop = (status: number, error: string) => ({ status, body: { error } });

  // The coexistence finish event carries only waba_id, so phoneNumberId may be missing.
  if (!code || !wabaId) return stop(400, "Missing required fields: code, wabaId");

  // Step 1
  const hasExtra = await deps.hasHotelColumns([...BASE_COLUMNS, ...EXTRA_COLUMNS]);
  if (!hasExtra && !(await deps.hasHotelColumns(BASE_COLUMNS))) {
    console.error("[whatsapp] connect stopped: hotels is missing WhatsApp columns (docs/go-live-whatsapp.sql)");
    return stop(
      503,
      "WhatsApp was not connected and nothing was changed on your phone or at Meta. Abeiku's database is not ready to save the connection. Please contact support, then try again.",
    );
  }

  // Step 2
  const token = await deps.exchangeCode(code);
  if (!token) return stop(502, `${NOT_CONNECTED} Meta did not accept the signup code. Press Connect WhatsApp again.`);

  // Step 3
  const browserSaysApp = input.finishEvent === COEXISTENCE_FINISH || input.isOnBizApp === true;
  let number: GraphNumber | undefined;
  try {
    const { data = [] } = await deps.graph<{ data?: GraphNumber[] }>(`${wabaId}/phone_numbers`, token, {
      query: { fields: "id,display_phone_number,is_on_biz_app,platform_type" },
    });
    const onApp = data.filter((n) => n.is_on_biz_app === true);
    number = input.phoneNumberId
      ? data.find((n) => n.id === input.phoneNumberId)
      : onApp.length === 1
        ? onApp[0]
        : undefined;
  } catch (err) {
    console.error("[whatsapp] phone number lookup failed:", err);
  }
  const graphSaysApp = number?.is_on_biz_app === true;
  const register = !!number && !browserSaysApp && !graphSaysApp && input.newNumber === true;

  if (graphSaysApp && !browserSaysApp) {
    return stop(
      409,
      `${NOT_CONNECTED} This number is used in the WhatsApp Business app, but the signup finished without the QR code step. ${REDO}`,
    );
  }
  if (!number || (!browserSaysApp && !register)) {
    return stop(
      409,
      `${NOT_CONNECTED} We could not confirm whether this number is used in the WhatsApp Business app, so we stopped to keep the app on your phone working. ${REDO} Only if the number has never been used in any WhatsApp app, tick the new number box first.`,
    );
  }

  // Step 4
  try {
    await deps.graph(`${wabaId}/subscribed_apps`, token, { method: "POST" });
  } catch (err) {
    console.error("WABA subscription failed:", err); // Non-fatal; can be retried manually
  }

  // Step 5
  let registrationPin: string | null = null;
  if (register) {
    registrationPin = String(randomInt(0, 1_000_000)).padStart(6, "0");
    try {
      await deps.graph(`${number.id}/register`, token, {
        body: { messaging_product: "whatsapp", pin: registrationPin },
      });
    } catch (err) {
      console.error("Phone registration failed:", err); // Non-fatal; may already be registered
      registrationPin = null;
    }
  }

  // Step 6
  const values = {
    whatsapp_access_token: token,
    whatsapp_phone_number_id: number.id,
    whatsapp_waba_id: wabaId,
    whatsapp_display_phone: number.display_phone_number || null,
    updated_at: new Date().toISOString(),
    ...(hasExtra
      ? {
          whatsapp_is_on_biz_app: !register,
          whatsapp_business_id: businessId ?? null,
          ...(registrationPin ? { whatsapp_registration_pin: registrationPin } : {}),
        }
      : {}),
  };
  const saveError = (await deps.saveHotel(values)) && (await deps.saveHotel(values));
  if (saveError) {
    console.error("[whatsapp] saving the connection failed twice:", saveError);
    return stop(
      500,
      "Meta accepted the connection, but Abeiku could not save it after two tries, so WhatsApp is not connected here yet. Nothing was changed on your phone. Press Connect WhatsApp again.",
    );
  }

  // Step 7: after the save, because each sync can only be started once.
  if (!register) {
    for (const syncType of ["smb_app_state_sync", "history"] as const) {
      try {
        const res = await deps.graph<{ request_id?: string }>(`${number.id}/smb_app_data`, token, {
          body: { messaging_product: "whatsapp", sync_type: syncType },
        });
        console.log(`[whatsapp] ${syncType} sync started for ${number.id}: ${res.request_id}`);
      } catch (err) {
        console.error(`[whatsapp] ${syncType} sync failed for ${number.id}:`, err);
      }
    }
  }

  return { status: 200, body: { ok: true, coexistence: !register } };
}
