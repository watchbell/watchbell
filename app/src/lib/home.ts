import type { Role } from "@/lib/roles";

// Owners land on the first-run page until something is connected or an app is watched (1.9: an app added by address
// lives in the built-in account, which isn't counted as a connection); after that, and for everyone else, the Overview.
export function homePath({ role, accountCount, watchedApps = 0 }: { role: Role; accountCount: number; watchedApps?: number }): string {
  return role === "owner" && accountCount === 0 && watchedApps === 0 ? "/welcome" : "/overview";
}
