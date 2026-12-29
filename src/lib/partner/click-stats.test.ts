import { describe, expect, it } from "vitest";
import type { Influencer } from "@/lib/db/influencers";
import { summarizeClicks } from "./click-stats";
import { buildAdminView } from "./views";

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1";
const now = new Date("2026-12-29T12:00:00Z");
const click = (influencer_id: string, clicked_at: string, user_agent: string | null = PHONE) => ({ influencer_id, clicked_at, user_agent });

describe("summarizeClicks", () => {
  it("counts people per partner: total, last 30 days, last click", () => {
    const s = summarizeClicks(
      [
        click("a", "2026-12-20T09:00:00Z"),
        click("a", "2026-12-28T09:00:00Z"),
        click("a", "2026-11-20T09:00:00Z"),
        click("a", "2026-12-29T09:00:00Z", "WhatsApp/2.23.20.0 A"),
        click("b", "2026-12-29T09:00:00Z", "curl/8.5.0"),
      ],
      now
    );
    expect(s.get("a")).toEqual({ total: 3, last_30_days: 2, last_click_at: "2026-12-28T09:00:00Z" });
    expect(s.has("b")).toBe(false);
  });

  it("a partner without clicks shows 0, not nothing", () => {
    const partner = { id: "b", name: "B", slug: "b", commission_value: 15 } as unknown as Influencer;
    const view = buildAdminView([partner], [], "https://aracuya.com", new Map());
    expect(view.partners[0].clicks).toEqual({ total: 0, last_30_days: 0, last_click_at: null });
  });
});
