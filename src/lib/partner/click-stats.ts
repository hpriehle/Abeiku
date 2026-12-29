import { isCountableClick } from "./clicks";

export interface ClickSummary {
  total: number;
  last_30_days: number;
  last_click_at: string | null;
}

export const NO_CLICKS: ClickSummary = { total: 0, last_30_days: 0, last_click_at: null };

/** The day a hotel's site began reporting visits, by hotel slug: earlier clicks were never recorded. */
export const CLICKS_COUNTED_SINCE: Record<string, string> = { aracuya: "2026-11-17" };

/** Clicks by people, per partner id. A partner without clicks is not in the map. */
export function summarizeClicks(
  rows: { influencer_id: string; clicked_at: string; user_agent: string | null }[],
  now: Date = new Date()
): Map<string, ClickSummary> {
  const since = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  const out = new Map<string, ClickSummary>();
  for (const r of rows) {
    if (!isCountableClick(r.user_agent)) continue;
    const s = out.get(r.influencer_id) ?? { ...NO_CLICKS };
    const at = Date.parse(r.clicked_at);
    s.total++;
    if (at >= since) s.last_30_days++;
    if (!s.last_click_at || at > Date.parse(s.last_click_at)) s.last_click_at = r.clicked_at;
    out.set(r.influencer_id, s);
  }
  return out;
}
