import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { selfhostMigrationsFolder } from "@/db/pglite";
import * as schema from "@/db/schema";
import { accounts, resources } from "@/db/schema";

const h = vi.hoisted(() => ({ db: undefined as unknown, redirect: vi.fn(), member: vi.fn() }));
vi.mock("@/db/client", () => ({ db: () => h.db }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("@/lib/auth", () => ({ requirePageMember: h.member }));

import Home from "./page";

let client: PGlite;
let pg: ReturnType<typeof drizzle<typeof schema>>;
const account = (provider: "manual" | "vercel", label: string) => ({ provider, label, credentialCiphertext: "none", credentialIv: "none", credentialKind: "none" });

beforeAll(async () => {
  client = await PGlite.create();
  pg = drizzle({ client, schema });
  await migrate(pg, { migrationsFolder: selfhostMigrationsFolder() });
  h.db = pg;
}, 60_000);
afterAll(async () => { await client.close(); });
beforeEach(async () => {
  await pg.delete(resources);
  await pg.delete(accounts);
  h.redirect.mockReset();
  h.member.mockResolvedValue({ role: "owner" });
});

// Watchbell 1.9: the built-in account that holds apps added by address isn't a connection, so a console whose only
// account is that one still sends the owner to Welcome.
describe("Home (/)", () => {
  it("counts only real connections: the built-in account alone still means Welcome", async () => {
    await pg.insert(accounts).values(account("manual", "Added by address"));
    await Home();
    expect(h.redirect).toHaveBeenCalledWith("/welcome");
  });

  it("a fresh install (no accounts, no apps) goes to Welcome", async () => {
    await Home();
    expect(h.redirect).toHaveBeenCalledWith("/welcome");
  });

  it("an owner whose only data is an app added by address goes to Overview", async () => {
    const [acc] = await pg.insert(accounts).values(account("manual", "Added by address")).returning({ id: accounts.id });
    await pg.insert(resources).values({ accountId: acc.id, kind: "app", externalId: "manual:kasir", name: "kasir", monitored: true });
    await Home();
    expect(h.redirect).toHaveBeenCalledWith("/overview");
  });

  it("an app added by address that is no longer watched, or gone, doesn't skip Welcome", async () => {
    const [acc] = await pg.insert(accounts).values(account("manual", "Added by address")).returning({ id: accounts.id });
    await pg.insert(resources).values([
      { accountId: acc.id, kind: "app", externalId: "manual:a", name: "a", monitored: false },
      { accountId: acc.id, kind: "app", externalId: "manual:b", name: "b", monitored: true, goneAt: new Date() },
    ]);
    await Home();
    expect(h.redirect).toHaveBeenCalledWith("/welcome");
  });

  it("goes to Overview once a provider is connected", async () => {
    await pg.insert(accounts).values(account("vercel", "me"));
    await Home();
    expect(h.redirect).toHaveBeenCalledWith("/overview");
  });
});
