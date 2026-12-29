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
  /** The number this hotel is connected to now; null when WhatsApp is not connected. Throws when it can't be read. */
  currentNumber(): Promise<CurrentNumber | null>;
  /** Whether another hotel in Abeiku has this number. Throws when it can't be read. */
  usedByAnotherHotel(phoneNumberId: string, displayPhone?: string): Promise<boolean>;
  /** Saves on the hotel; returns an error message, or null on success. */
  saveHotel(values: Record<string, unknown>): Promise<string | null>;
}

export interface CurrentNumber {
  phoneNumberId: string | null;
  displayPhone: string | null;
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
 * When the hotel already has a connected number ("Connect a different number"), the hotel row is
 * the only thing that decides which number is live, so it is untouched until the single save in
 * step 6: /register is never called, a failed subscribe stops, and nothing is undone at Meta for
 * the old number.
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

  const current = await deps.currentNumber();
  // The button on screen when the message shows: the confirm step stays open after a stop.
  const button = current ? "Continue" : "Connect WhatsApp";
  const notConnected = `${current ? "The new number" : "WhatsApp"} was not connected and nothing was changed on your phone.`;
  const redo = `Press ${button} again, choose to connect your existing WhatsApp Business app number, and scan the QR code with that phone when asked.`;

  // Step 1. A replacement needs every column: the old number's flags and pin can't stay behind.
  const hasExtra = await deps.hasHotelColumns([...BASE_COLUMNS, ...EXTRA_COLUMNS]);
  if (!hasExtra && (current || !(await deps.hasHotelColumns(BASE_COLUMNS)))) {
    console.error("[whatsapp] connect stopped: hotels is missing WhatsApp columns (docs/go-live-whatsapp.sql)");
    return stop(
      503,
      `${current ? "The new number" : "WhatsApp"} was not connected and nothing was changed on your phone or at Meta. Abeiku's database is not ready to save the connection. Please contact support, then try again.`,
    );
  }

  // Step 2
  const token = await deps.exchangeCode(code);
  if (!token) return stop(502, `${notConnected} Meta did not accept the signup code. Press ${button} again.`);

  // Step 3
  const browserSaysApp = input.finishEvent === COEXISTENCE_FINISH || input.isOnBizApp === true;
  let number: GraphNumber | undefined;
  try {
    const { data = [] } = await deps.graph<{ data?: GraphNumber[] }>(`${wabaId}/phone_numbers`, token, {
      query: { fields: "id,display_phone_number,is_on_biz_app,platform_type" },
    });
    let onApp = data.filter((n) => n.is_on_biz_app === true);
    // Old and new number can share one WhatsApp Business Account; the other one is the one just added.
    if (onApp.length > 1) onApp = onApp.filter((n) => n.id !== current?.phoneNumberId);
    number = input.phoneNumberId
      ? data.find((n) => n.id === input.phoneNumberId)
      : onApp.length === 1
        ? onApp[0]
        : undefined;
  } catch (err) {
    console.error("[whatsapp] phone number lookup failed:", err);
  }
  const graphSaysApp = number?.is_on_biz_app === true;
  const register = !current && !!number && !browserSaysApp && !graphSaysApp && input.newNumber === true;
  // Already connected here: nothing gets registered, so refreshing its token needs no guard.
  const sameId = !!number && number.id === current?.phoneNumberId;

  if (graphSaysApp && !browserSaysApp && !sameId) {
    return stop(
      409,
      `${notConnected} This number is used in the WhatsApp Business app, but the signup finished without the QR code step. ${redo}`,
    );
  }
  if (!number || (!browserSaysApp && !register && !sameId)) {
    return stop(
      409,
      `${notConnected} We could not confirm whether this number is used in the WhatsApp Business app, so we stopped to keep the app on your phone working. ${redo}${current ? "" : " Only if the number has never been used in any WhatsApp app, tick the new number box first."}`,
    );
  }
  if (await deps.usedByAnotherHotel(number.id, number.display_phone_number)) {
    return stop(409, `${notConnected} This number is already connected to another hotel in Abeiku.`);
  }

  // Step 4
  try {
    await deps.graph(`${wabaId}/subscribed_apps`, token, { method: "POST" });
  } catch (err) {
    console.error("WABA subscription failed:", err); // Non-fatal on a first connect; can be retried manually
    // Replacing a working number with one whose messages never arrive would lose guests.
    if (current && !sameId) {
      return stop(502, `${notConnected} Meta did not turn on messages for it. Press ${button} again in a few minutes.`);
    }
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
          whatsapp_is_on_biz_app: browserSaysApp || graphSaysApp,
          whatsapp_business_id: businessId ?? null,
          // The pin belongs to one number: clear the old number's when the number changes.
          ...(registrationPin || (current && !sameId) ? { whatsapp_registration_pin: registrationPin } : {}),
        }
      : {}),
  };
  const saveError = (await deps.saveHotel(values)) && (await deps.saveHotel(values));
  if (saveError) {
    console.error("[whatsapp] saving the connection failed twice:", saveError);
    return stop(
      500,
      `Meta accepted the connection, but Abeiku could not save it after two tries, so ${current ? "the new number" : "WhatsApp"} is not connected here yet. Nothing was changed on your phone. Press ${button} again.`,
    );
  }

  // Step 7: after the save, because each sync can only be started once.
  if (browserSaysApp) {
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

  const digits = (phone?: string | null) => phone?.replace(/\D/g, "") || null;
  const newDigits = digits(number.display_phone_number);
  return {
    status: 200,
    body: {
      ok: true,
      coexistence: browserSaysApp || graphSaysApp,
      displayPhone: number.display_phone_number ?? null,
      // Meta can give the same phone number a new id when it is onboarded again.
      sameNumber: sameId || (!!newDigits && newDigits === digits(current?.displayPhone)),
    },
  };
}
