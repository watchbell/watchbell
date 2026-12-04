"use client";

import { useRef, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/kit";
import { fixTransitiveDependencies } from "./deps-actions";

// Watchbell 1.8.8: App page → Dependencies → Fix transitive packages in a PR (owner only). The request is quick (the
// lockfile is updated by GitHub Actions afterwards); a second click while it runs is ignored.
export function TransitiveFixButton({ appId }: { appId: string }) {
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const run = () => {
    if (busy.current) return;
    busy.current = true;
    start(async () => {
      try {
        const r = await fixTransitiveDependencies(appId);
        if (r.ok) toast.success(r.message ?? "");
        else toast.error(r.error);
      } catch {
        toast.error("Watchbell didn't answer. Check that it's still running, then try again.");
      } finally {
        busy.current = false;
      }
    });
  };
  return <Button size="sm" onClick={run} disabled={pending}>{pending ? "Asking GitHub Actions…" : "Fix transitive packages in a PR"}</Button>;
}
