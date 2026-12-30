"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { GRAPH_API_VERSION } from "@/lib/whatsapp/graph";

declare global {
  interface Window {
    FB: {
      init: (params: {
        appId: string;
        xfbml: boolean;
        version: string;
      }) => void;
      login: (
        callback: (response: { authResponse?: { code?: string } }) => void,
        options: Record<string, unknown>
      ) => void;
    };
    fbAsyncInit: () => void;
  }
}

// Embedded Signup v5 session info. waba_id is the v4 field, kept as a fallback.
interface SessionInfo {
  phone_number_id?: string;
  messaging_account_ids?: string[];
  waba_id?: string;
  business_id?: string;
  is_on_biz_app?: boolean;
  // Raw finish event name; the server decides what it means.
  event?: string;
}

/** With `currentNumber` (WhatsApp is connected) this is the "Connect a different number" card. */
export function EmbeddedSignup({ currentNumber }: { currentNumber?: string }) {
  const router = useRouter();
  const [sdkReady, setSdkReady] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [newNumber, setNewNumber] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ phone: string; same: boolean } | null>(null);
  const sessionInfoRef = useRef<SessionInfo | null>(null);

  const appId = process.env.NEXT_PUBLIC_WHATSAPP_APP_ID;
  const configId = process.env.NEXT_PUBLIC_WHATSAPP_CONFIG_ID;

  // Listen for session info from the Embedded Signup popup
  const handleMessage = useCallback((event: MessageEvent) => {
    if (
      event.origin !== "https://www.facebook.com" &&
      event.origin !== "https://web.facebook.com"
    ) {
      return;
    }

    try {
      const data =
        typeof event.data === "string" ? JSON.parse(event.data) : event.data;

      if (data.type === "WA_EMBEDDED_SIGNUP") {
        if (data.event === "FINISH" || data.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
          sessionInfoRef.current = { ...data.data, event: data.event };
        } else if (data.event === "ERROR") {
          console.error("Embedded Signup error:", data.data);
        }
      }
    } catch {
      // Ignore non-JSON messages
    }
  }, []);

  useEffect(() => {
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [handleMessage]);

  // Initialize FB SDK when script loads
  function handleSdkLoad() {
    if (window.FB && appId) {
      window.FB.init({
        appId,
        xfbml: false,
        version: GRAPH_API_VERSION,
      });
      setSdkReady(true);
    }
  }

  const stillConnected = currentNumber ? ` ${currentNumber} is still connected and keeps working.` : "";

  async function handleConnect() {
    if (!window.FB || !configId) return;

    setConnecting(true);
    setError("");
    sessionInfoRef.current = null;

    // The SDK throws on an async callback ("Expression is of type asyncfunction,
    // not function") before opening the popup, so wrap the async work.
    window.FB.login(
      (response) => void (async () => {
        const code = response.authResponse?.code;
        if (!code) {
          setConnecting(false);
          setError(`Signup was cancelled or failed. Please try again.${stillConnected}`);
          return;
        }

        // The session info postMessage can arrive just after the login callback
        for (let i = 0; i < 20 && !sessionInfoRef.current; i++) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }

        const sessionInfo = sessionInfoRef.current;
        const wabaId = sessionInfo?.messaging_account_ids?.[0] ?? sessionInfo?.waba_id;
        // The WhatsApp Business app finish event carries no phone_number_id; the server looks it up.
        if (!sessionInfo || !wabaId) {
          setConnecting(false);
          setError(
            `Could not retrieve WhatsApp account details. Please try again.${stillConnected}`
          );
          return;
        }

        try {
          const res = await fetch("/api/auth/whatsapp/callback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              code,
              phoneNumberId: sessionInfo.phone_number_id,
              wabaId,
              businessId: sessionInfo.business_id,
              finishEvent: sessionInfo.event,
              // Raw: a missing flag stays missing (JSON drops undefined), it is not false.
              isOnBizApp: sessionInfo.is_on_biz_app,
              newNumber,
            }),
          });

          const data = await res.json();
          if (!res.ok) {
            setError(`${data.error || "Failed to connect WhatsApp."}${stillConnected}`);
          } else if (currentNumber) {
            setConfirming(false);
            setDone({ phone: data.displayPhone || "the new number", same: data.sameNumber });
          }
          if (!res.ok || currentNumber) setConnecting(false);
        } catch {
          // No readable answer: the save may or may not have happened, so don't claim either.
          setError("We did not get an answer from Abeiku. Check the top of this page to see which number is connected.");
          setConnecting(false);
        }
        router.refresh();
      })(),
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        // v5: WhatsApp Business app onboarding (coexistence) is on by default,
        // so a hotel can keep using its existing WhatsApp Business app number.
        extras: { version: "v5" },
      }
    );
  }

  if (!appId || !configId) {
    return (
      <div className="admin-card">
        <p className="text-sm text-gray-500">
          WhatsApp connection is not available yet. Please contact support.
        </p>
      </div>
    );
  }

  return (
    <div className="admin-card">
      <Script
        src="https://connect.facebook.net/en_US/sdk.js"
        // onReady, not onLoad: it also runs when this card mounts again after the SDK has loaded.
        onReady={handleSdkLoad}
        strategy="lazyOnload"
      />

      {currentNumber ? (
        <>
          <h3 className="text-lg font-semibold text-gray-900 mb-1">
            Change number
          </h3>
          {done && (
            <div role="status" className="admin-success mb-4 space-y-1">
              {done.same ? (
                <p>{done.phone} is the number already connected. We refreshed its connection; nothing else changed.</p>
              ) : (
                <>
                  <p>{done.phone} is now connected.</p>
                  <p>Booking alert templates must be approved again on the new number.</p>
                </>
              )}
            </div>
          )}
          {confirming ? (
            <>
              <p className="text-sm font-medium text-gray-900 mb-2">
                Connect a different number instead of {currentNumber}?
              </p>
              <ul className="list-disc pl-5 text-sm text-gray-600 space-y-1 mb-4">
                <li>{currentNumber} keeps working here until the new number is connected.</li>
                <li>After that, new messages to {currentNumber} no longer show in Abeiku.</li>
                <li>Chats already in Abeiku stay.</li>
              </ul>
              <p className="text-sm text-gray-600 mb-4">
                Have the phone with the new number ready, with the WhatsApp
                Business app open. Choose to connect your existing number and
                scan the QR code with that phone.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={handleConnect}
                  disabled={!sdkReady || connecting}
                  className="admin-btn-primary"
                >
                  {connecting ? "Connecting..." : !sdkReady ? "Loading..." : "Continue"}
                </button>
                <button
                  onClick={() => {
                    setConfirming(false);
                    setError("");
                  }}
                  disabled={connecting}
                  className="admin-btn-secondary"
                >
                  Keep current number
                </button>
              </div>
            </>
          ) : (
            <button
              onClick={() => {
                setConfirming(true);
                setDone(null);
              }}
              className="admin-btn-secondary"
            >
              Connect a different number
            </button>
          )}
        </>
      ) : (
        <>
          <h3 className="text-lg font-semibold text-gray-900 mb-1">
            Connect WhatsApp
          </h3>
          <p className="text-sm text-gray-500 mb-4">
            Sign in with Facebook to connect your WhatsApp Business number. If you
            already use the WhatsApp Business app, choose to connect your existing
            number: you can keep chatting from the app while Abeiku sends templates.
            Keep the app open on your phone while it syncs.
          </p>

          <label className="flex items-start gap-2 text-sm text-gray-700 mb-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={newNumber}
              onChange={(e) => setNewNumber(e.target.checked)}
              disabled={connecting}
            />
            This is a new number, not used in any WhatsApp app
          </label>
          {newNumber && (
            <p className="text-sm text-amber-700 mb-4">
              Warning: leave this off if the number is used in WhatsApp or the
              WhatsApp Business app on any phone. Connecting it as a new number can
              log that phone out of the app.
            </p>
          )}

          <button
            onClick={handleConnect}
            disabled={!sdkReady || connecting}
            className="admin-btn-primary"
          >
            {connecting
              ? "Connecting..."
              : !sdkReady
                ? "Loading..."
                : "Connect WhatsApp"}
          </button>
        </>
      )}

      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </div>
  );
}
