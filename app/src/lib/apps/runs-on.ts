import { HOSTS } from "@/data/hosting";

// Watchbell 1.9 (spec §2): Add an app › Runs on. The host names of Deploy an app (src/data/hosting.ts), with a VPS
// first and "Something else" last. Plain data for the form and the action that checks it.
export const RUNS_ON: readonly string[] = [
  "VPS (own server)",
  ...[...new Set(Object.values(HOSTS).map((h) => h.name))].filter((n) => n !== "VPS (own server)" && n !== "Something else"),
  "Something else",
];

// ?host=<id> from Deploy an app step 4: the host's name when it is one of the list, else nothing.
export function runsOnFor(host: string | string[] | undefined): string | undefined {
  if (typeof host !== "string" || !Object.hasOwn(HOSTS, host)) return undefined;
  const name = HOSTS[host].name;
  return RUNS_ON.includes(name) ? name : undefined;
}
