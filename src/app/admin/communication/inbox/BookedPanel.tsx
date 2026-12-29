"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/admin/api-client";
import { BOOKED_CURRENCIES, SITE_ROOMS, refMeaning, type SiteMessage } from "@/lib/whatsapp/site-ref";
import { ErrorNotice, useAdminAction } from "../../useAdminAction";

type Booked = { check_in: string; check_out: string; room: string; amount: number; currency: string };
type Info = { available: boolean; enabled?: boolean; site?: SiteMessage | null; booked?: Booked | null };
type Outcome =
  | { status: "booked"; booked: Booked; same: boolean }
  | { status: "taken" | "undone" | "failed" }
  | { status: "refused"; error: string };

const API = "/api/admin/whatsapp-booked";

const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const stay = (a?: string, b?: string) => (a && b ? `${day(a)} – ${day(b)}` : null);
const money = (amount: number, currency: string) =>
  `${currency === "GHS" ? "GH₵" : currency === "USD" ? "$" : `${currency} `}${Number(amount).toLocaleString("en-US")}`;

/** Under the thread header: where the guest came from, and "Mark as booked". Render with key={conversationId}. */
export function BookedPanel({ conversationId }: { conversationId: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [step, setStep] = useState<"closed" | "form" | "confirm">("closed");
  const [form, setForm] = useState({ check_in: "", check_out: "", room: "", guests: "", amount: "", currency: "GHS" });
  const [outcome, setOutcome] = useState<"taken" | "undone" | "failed" | "kept" | null>(null);
  // Bookings of these dates that were undone on the site: each needs a new ref (bookingRef).
  const [again, setAgain] = useState(0);
  const { busy, error, setError, run } = useAdminAction();

  useEffect(() => {
    let cancelled = false;
    apiRequest<Info>(`${API}?conversationId=${encodeURIComponent(conversationId)}`).then((r) => {
      if (cancelled || !r.ok) return; // the thread works without this strip
      setInfo(r.data);
      const s = r.data.site;
      if (s) {
        setForm((f) => ({
          ...f,
          check_in: s.checkIn ?? "",
          check_out: s.checkOut ?? "",
          room: s.room ?? "",
          guests: s.guests ? String(s.guests) : "",
          amount: s.totalGhs ? String(s.totalGhs) : "",
        }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  if (!info?.available) return null;
  const { site, booked, enabled } = info;
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function confirm() {
    const n = outcome === "undone" ? again + 1 : again;
    setAgain(n);
    setOutcome(null);
    const r = await run("book", () => apiRequest<Outcome>(API, { method: "POST", json: { conversationId, ...form, again: n } }));
    if (!r) return;
    if (!r.ok) return setStep("form");
    if (r.data.status === "refused") {
      setError(r.data.error); // the site's own sentence
      return setStep("form");
    }
    if (r.data.status === "booked") {
      const { booked, same } = r.data;
      setInfo((i) => i && { ...i, booked });
      if (!same) setOutcome("kept");
      return setStep("closed");
    }
    setOutcome(r.data.status);
    if (r.data.status === "taken") setStep("form");
  }

  const ref = site?.siteRef ? refMeaning(site.siteRef) : null;
  const siteFacts = site && [stay(site.checkIn, site.checkOut), site.room, ref?.label].filter(Boolean);

  return (
    <div className="shrink-0 max-h-[60%] overflow-y-auto px-4 py-2 border-b border-gray-100 bg-gray-50 text-xs text-gray-700 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {site && (
          <p className="min-w-0 break-words">
            <span className="mr-1.5 px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-medium whitespace-nowrap">
              From the website
            </span>
            {siteFacts!.join(" · ")}
          </p>
        )}
        {booked && (
          <p className="font-medium text-green-800" role="status">
            Booked · {money(booked.amount, booked.currency)} · {stay(booked.check_in, booked.check_out)} · {booked.room}
          </p>
        )}
        {step === "closed" && (
          <button
            type="button"
            className="admin-btn-secondary ml-auto"
            disabled={!enabled}
            onClick={() => {
              setError(null);
              setOutcome(null);
              setAgain(0);
              setStep("form");
            }}
          >
            {!enabled ? "Mark as booked: not switched on yet" : booked ? "Mark another booking" : "Mark as booked"}
          </button>
        )}
      </div>

      {error && <ErrorNotice message={error} />}
      {outcome === "taken" && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          Those dates are already taken on the aracuya.com calendar. Nothing was booked.
        </p>
      )}
      {outcome === "kept" && booked && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          These dates were already booked from this chat as {money(booked.amount, booked.currency)} · {booked.room}.
          Nothing was changed. To change it, edit the booking on the calendar.
        </p>
      )}
      {outcome === "undone" && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          This booking was made before and then undone on aracuya.com&apos;s Booked page. Nothing is booked now. You can
          book it again as a new booking.
        </p>
      )}
      {outcome === "failed" && (
        <p className="admin-error" role="alert">
          We couldn&apos;t reach aracuya.com, so the booking may not be saved yet. Try again: it can&apos;t be booked twice.
        </p>
      )}

      {step === "form" && (
        <form
          className="grid grid-cols-2 xl:grid-cols-3 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setOutcome(null);
            setAgain(0);
            setStep("confirm");
          }}
        >
          <label className="block">
            <span className="admin-label">Check-in</span>
            <input type="date" required min={new Date().toISOString().slice(0, 10)} className="admin-input w-full" value={form.check_in} onChange={set("check_in")} />
          </label>
          <label className="block">
            <span className="admin-label">Check-out</span>
            <input type="date" required min={form.check_in || undefined} className="admin-input w-full" value={form.check_out} onChange={set("check_out")} />
          </label>
          <label className="block">
            <span className="admin-label">Room</span>
            <select required className="admin-input w-full" value={form.room} onChange={set("room")}>
              <option value="">Choose…</option>
              {SITE_ROOMS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="admin-label">Guests</span>
            <input type="number" required min={1} max={20} step={1} inputMode="numeric" className="admin-input w-full" value={form.guests} onChange={set("guests")} />
          </label>
          <label className="block">
            <span className="admin-label">Amount paid</span>
            <input type="number" required min={0.01} step="any" inputMode="decimal" className="admin-input w-full" value={form.amount} onChange={set("amount")} />
          </label>
          <label className="block">
            <span className="admin-label">Currency</span>
            <select className="admin-input w-full" value={form.currency} onChange={set("currency")}>
              {BOOKED_CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <div className="col-span-full flex justify-end gap-2">
            <button
              type="button"
              className="admin-btn-ghost"
              onClick={() => {
                setError(null);
                setOutcome(null);
                setStep("closed");
              }}
            >
              Cancel
            </button>
            <button type="submit" className="admin-btn-primary">
              Review
            </button>
          </div>
        </form>
      )}

      {step === "confirm" && (
        <div className="space-y-2">
          <p className="text-sm text-gray-900">
            Book <strong>{form.room}</strong>, {stay(form.check_in, form.check_out)}, {form.guests}{" "}
            {form.guests === "1" ? "guest" : "guests"}, paid <strong>{money(Number(form.amount), form.currency)}</strong>?
          </p>
          <p>
            This closes these nights on aracuya.com{ref?.ad ? " and counts the booking for the ad it came from" : ""}.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="admin-btn-ghost"
              disabled={busy}
              onClick={() => {
                setOutcome(null);
                setAgain(0);
                setStep("form");
              }}
            >
              Back
            </button>
            <button type="button" className="admin-btn-primary" disabled={busy} onClick={confirm}>
              {busy ? "Booking…" : outcome === "failed" ? "Try again" : outcome === "undone" ? "Book it again" : "Confirm booking"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
