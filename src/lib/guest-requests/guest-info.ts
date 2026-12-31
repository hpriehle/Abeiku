// The fields of Settings > Guest info. Pure: the form and its API route share it.

export interface GuestInfo {
  wifi_name: string | null;
  wifi_password: string | null;
  breakfast_hours: string | null;
  house_notes: string | null;
  meals: { name: string; price: number }[];
}

const LIMITS = { wifi_name: 100, wifi_password: 100, breakfast_hours: 100, house_notes: 1000 } as const;
const LABELS = { wifi_name: "wifi name", wifi_password: "wifi password", breakfast_hours: "breakfast hours", house_notes: "house notes" } as const;

export function parseGuestInfo(input: unknown): { ok: true; info: GuestInfo } | { ok: false; error: string } {
  const body = (input ?? {}) as Record<string, unknown>;
  const info = { meals: [] } as unknown as GuestInfo;
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const v = body[key] ?? "";
    // Every field is sent: a missing one must not clear what is stored.
    if (!(key in body) || typeof v !== "string") return { ok: false, error: `The ${LABELS[key]} is missing.` };
    if (v.trim().length > LIMITS[key]) return { ok: false, error: `The ${LABELS[key]} can have at most ${LIMITS[key]} characters.` };
    info[key] = v.trim() || null;
  }
  if (!Array.isArray(body.meals) || body.meals.length > 50) return { ok: false, error: "Add at most 50 meals." };
  for (const m of body.meals as { name?: unknown; price?: unknown }[]) {
    const name = typeof m?.name === "string" ? m.name.trim().replace(/\s+/g, " ") : "";
    const price = Number(m?.price);
    if (!name || name.length > 60) return { ok: false, error: "Every meal needs a name of at most 60 characters." };
    if (m.price === "" || m.price == null || !Number.isFinite(price) || price <= 0 || price > 100_000) return { ok: false, error: `Enter a price for ${name}.` };
    if (info.meals.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `${name} is on the list twice.` };
    info.meals.push({ name, price: Math.round(price * 100) / 100 });
  }
  return { ok: true, info };
}
