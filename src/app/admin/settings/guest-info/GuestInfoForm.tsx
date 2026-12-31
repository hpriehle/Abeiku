"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { apiRequest } from "@/lib/admin/api-client";
import type { GuestInfo } from "@/lib/guest-requests/guest-info";
import { FormStatus, type FormMessage } from "../../useAdminAction";

export function GuestInfoForm({ info, currency }: { info: GuestInfo; currency: string }) {
  const [form, setForm] = useState({
    wifi_name: info.wifi_name ?? "",
    wifi_password: info.wifi_password ?? "",
    breakfast_hours: info.breakfast_hours ?? "",
    house_notes: info.house_notes ?? "",
  });
  const [meals, setMeals] = useState(info.meals.map((m, key) => ({ key, name: m.name, price: m.price ? String(m.price) : "" })));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<FormMessage>(null);

  const setMeal = (key: number, change: { name?: string; price?: string }) =>
    setMeals((all) => all.map((m) => (m.key === key ? { ...m, ...change } : m)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setMsg(null);
    const r = await apiRequest("/api/admin/guest-info", {
      method: "PATCH",
      // A row left empty is not a meal.
      json: { ...form, meals: meals.filter((m) => m.name.trim() || m.price.trim()).map(({ name, price }) => ({ name, price })) },
      fallbackError: "We couldn't save the guest info. Please try again.",
    });
    setMsg(r.ok ? { kind: "ok", text: "Saved." } : { kind: "error", text: r.error });
    setSaving(false);
  }

  const field = (key: "wifi_name" | "wifi_password" | "breakfast_hours", label: string, placeholder: string, hint?: string) => (
    <div>
      <label htmlFor={`guest-${key}`} className="admin-label">{label}</label>
      <input
        id={`guest-${key}`}
        type="text"
        autoComplete="off"
        maxLength={100}
        value={form[key]}
        placeholder={placeholder}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        aria-describedby={hint ? `guest-${key}-hint` : undefined}
        className="admin-input"
      />
      {hint && <p id={`guest-${key}-hint`} className="admin-hint">{hint}</p>}
    </div>
  );

  return (
    <form onSubmit={save} className="admin-card space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {field("wifi_name", "Wifi name", "The network guests see")}
        {field("wifi_password", "Wifi password", "Not set", "Guests get it from their check-in day, not before.")}
      </div>
      {field("breakfast_hours", "Breakfast hours", "from 7 to 10 AM", "Guests read: “Breakfast is from 7 to 10 AM.”")}

      <fieldset>
        <legend className="admin-label">Meals guests can order</legend>
        <p className="admin-hint mb-2">Orders go to the manager on WhatsApp with the price. Nothing is paid in the chat.</p>
        <div className="space-y-2">
          {meals.map((m, i) => (
            <div key={m.key} className="flex items-center gap-2">
              <input
                type="text"
                aria-label={`Meal ${i + 1}`}
                placeholder="Meal"
                maxLength={60}
                value={m.name}
                onChange={(e) => setMeal(m.key, { name: e.target.value })}
                className="admin-input flex-1 min-w-0"
              />
              <span className="text-sm text-gray-600" aria-hidden="true">{currency}</span>
              <div className="w-24 shrink-0">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={`Price of meal ${i + 1} in ${currency}`}
                  placeholder="Price"
                  value={m.price}
                  onChange={(e) => setMeal(m.key, { price: e.target.value })}
                  className="admin-input"
                />
              </div>
              <button
                type="button"
                onClick={() => setMeals((all) => all.filter((x) => x.key !== m.key))}
                aria-label={`Remove ${m.name || `meal ${i + 1}`}`}
                className="inline-flex items-center justify-center size-10 shrink-0 rounded-lg text-gray-600 hover:bg-gray-100"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setMeals((all) => [...all, { key: Math.max(-1, ...all.map((m) => m.key)) + 1, name: "", price: "" }])}
          className="admin-btn-secondary mt-2"
        >
          Add a meal
        </button>
      </fieldset>

      <div>
        <label htmlFor="guest-notes" className="admin-label">House notes</label>
        <textarea
          id="guest-notes"
          rows={4}
          maxLength={1000}
          value={form.house_notes}
          onChange={(e) => setForm((f) => ({ ...f, house_notes: e.target.value }))}
          placeholder="House rules and anything guests should know"
          className="admin-input"
        />
        <p className="admin-hint">Sent as written when a guest asks for the house rules.</p>
      </div>

      <div className="flex items-center gap-3">
        <button type="submit" disabled={saving} className="admin-btn-primary">
          {saving ? "Saving..." : "Save"}
        </button>
        <FormStatus message={msg} />
      </div>
    </form>
  );
}
