import { readEnv, type EnvSource } from "./brand-env";

// 1.8.10: Vercel sets VERCEL=1 in its builds and functions; a self-hosted Watchbell (npm package, VM) never does. Used
// to keep Vercel-only scripts (/_vercel/insights) off self-host pages, where they 404.
// Final review: the self-host package's build may inherit VERCEL=1 from the packing shell; WATCHBELL_MODE=selfhost is
// set at build and at run time, so it wins.
export const onVercel = (env: EnvSource = process.env): boolean =>
  env.VERCEL === "1" && readEnv(env, "MODE")?.trim() !== "selfhost";
