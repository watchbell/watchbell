import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selfhostMigrationsFolder } from "@/db/pglite";
import * as schema from "@/db/schema";
import { accounts, dependencyVulns, githubRepos } from "@/db/schema";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
let repoId: string;

const vuln = (over: Record<string, unknown> = {}) => ({
  repoId,
  package: "requests",
  installedVersion: "2.0.0",
  vulnId: "GHSA-xxxx",
  severity: "high" as const,
  ...over,
});

beforeAll(async () => {
  client = await PGlite.create();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: selfhostMigrationsFolder() });
  const [acc] = await db
    .insert(accounts)
    .values({ provider: "github", label: "t", credentialCiphertext: "x", credentialIv: "x", credentialKind: "token" })
    .returning();
  const [repo] = await db
    .insert(githubRepos)
    .values({ accountId: acc.id, externalId: "1", owner: "o", name: "n", fullName: "o/n" })
    .returning();
  repoId = repo.id;
});

afterAll(async () => {
  await client.close();
});

describe("1.9 any language migration", () => {
  it("accepts the manual provider", async () => {
    const [row] = await db
      .insert(accounts)
      .values({ provider: "manual", label: "m", credentialCiphertext: "x", credentialIv: "x", credentialKind: "none" })
      .returning();
    expect(row.provider).toBe("manual");
  });

  it("old advisory rows read as npm", async () => {
    const [row] = await db.insert(dependencyVulns).values(vuln({ package: "left-pad" })).returning();
    const [read] = await db.select().from(dependencyVulns).where(eq(dependencyVulns.id, row.id));
    expect(read.ecosystem).toBe("npm");
    expect(read.file).toBeNull();
  });

  it("the same package and version can be open on npm and PyPI", async () => {
    await db.insert(dependencyVulns).values(vuln({ ecosystem: "npm" }));
    await expect(db.insert(dependencyVulns).values(vuln({ ecosystem: "PyPI", file: "requirements.txt" }))).resolves.toBeDefined();
    await expect(db.insert(dependencyVulns).values(vuln({ ecosystem: "PyPI" }))).rejects.toThrow();
  });
});
