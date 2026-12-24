import type { NavItem } from "@/lib/nav";

// Watchbell 1.9 (spec §8): the date each version was released (ISO, YYYY-MM-DD). A page tagged `since: "1.9"` carries its
// NEW / UPDATED tag for 30 days from that date. A version without a date tags nothing.
export const RELEASED: Record<string, string> = { "1.9": "2026-12-24" };

export const TAG_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

// "new" or "updated" from day 0 through day 29 after the release date (UTC days); null before it, from day 30 on, or when
// the item has no tag or its version has no date. `released` is a parameter so tests can inject dates.
export function navTag(item: NavItem, now: Date, released: Record<string, string> = RELEASED): "new" | "updated" | null {
  if (!item.tag || !item.since) return null;
  const date = released[item.since];
  if (!date) return null;
  const start = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(start)) return null;
  const age = Math.floor((now.getTime() - start) / DAY);
  return age >= 0 && age < TAG_DAYS ? item.tag : null;
}
