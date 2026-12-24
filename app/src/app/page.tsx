import { and, count, eq, isNull, ne } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { accounts, resources } from "@/db/schema";
import { requirePageMember } from "@/lib/auth";
import { homePath } from "@/lib/home";

export default async function Home() {
  const member = await requirePageMember();
  // 1.9: the built-in account of apps added by address isn't a connection, so it alone doesn't skip Welcome; a watched
  // app (one added by address included) does.
  const [[{ n }], [{ apps }]] = await Promise.all([
    db().select({ n: count() }).from(accounts).where(ne(accounts.provider, "manual")),
    db().select({ apps: count() }).from(resources).where(and(eq(resources.kind, "app"), eq(resources.monitored, true), isNull(resources.goneAt))),
  ]);
  redirect(homePath({ role: member.role, accountCount: n, watchedApps: apps }));
}
