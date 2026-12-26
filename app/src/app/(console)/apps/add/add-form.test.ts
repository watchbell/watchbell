import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ addApp: vi.fn(), checkAddedApp: vi.fn() }));

import { HOSTS } from "@/data/hosting";
import { RUNS_ON, runsOnFor } from "@/lib/apps/runs-on";
import { AddForm, CheckTrack } from "./add-form";

const repos = [{ id: "r1", fullName: "acme/kasir" }, { id: "r2", fullName: "acme/kurir-api" }];
const render = (vercel = true) => renderToStaticMarkup(h(AddForm, { repos, hosts: RUNS_ON, vercel }));
const options = (html: string, id: string) => {
  const select = html.match(new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`))?.[1] ?? "";
  return [...select.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
};

describe("RUNS_ON (the Runs on list)", () => {
  it("is VPS, every host of Deploy an app, then Something else", () => {
    expect(RUNS_ON[0]).toBe("VPS (own server)");
    expect(RUNS_ON.at(-1)).toBe("Something else");
    for (const host of Object.values(HOSTS)) expect(RUNS_ON).toContain(host.name);
    expect(new Set(RUNS_ON).size).toBe(RUNS_ON.length);
  });
});

describe("runsOnFor (?host= from Deploy an app)", () => {
  it("maps a host id to its name, ignoring unknown or repeated values", () => {
    expect(runsOnFor("render")).toBe("Render");
    expect(runsOnFor("fly")).toBe("Fly.io");
    expect(runsOnFor("nope")).toBeUndefined();
    expect(runsOnFor(undefined)).toBeUndefined();
    expect(runsOnFor(["render", "fly"])).toBeUndefined();
  });
});

describe("AddForm (Hosting › Add an app)", () => {
  it("has the fields Name, Address, GitHub repository, Folder in the repository, Runs on", () => {
    const out = render();
    for (const [id, label] of [["add-name", "Name"], ["add-url", "Address"], ["add-repo", "GitHub repository (optional)"], ["add-dir", "Folder in the repository (optional)"], ["add-host", "Runs on"]]) {
      expect(out).toContain(`for="${id}"`);
      expect(out).toContain(`>${label}</label>`);
    }
    for (const name of ["name", "url", "repoId", "rootDir", "host"]) expect(out).toContain(`name="${name}"`);
    expect(out).toContain('type="url"');
    expect(out).toContain("Add and check now");
  });

  it("lists VPS (own server) and every host name from HOSTS under Runs on", () => {
    const hosts = options(render(), "add-host");
    expect(hosts).toContain("VPS (own server)");
    expect(hosts).toContain("Something else");
    for (const host of Object.values(HOSTS)) expect(hosts).toContain(host.name);
  });

  it("preselects Runs on from initialHost, and ignores a name that isn't listed", () => {
    const sel = (initialHost?: string) => renderToStaticMarkup(h(AddForm, { repos, hosts: RUNS_ON, vercel: true, initialHost }));
    expect(sel("Render")).toMatch(/<option[^>]*selected[^>]*>Render<\/option>/);
    expect(sel("Nowhere")).toMatch(/<option[^>]*selected[^>]*>VPS \(own server\)<\/option>/);
  });

  it("lists the repositories Watchbell reads, none picked first", () => {
    const out = render();
    expect(options(out, "add-repo")).toEqual(["(none)", "acme/kasir", "acme/kurir-api"]);
    expect(out).toContain('value="r1"');
    expect(out).toContain("No repository: monitors, pictures and heartbeats still work; no dependency checks or deploy history.");
  });

  it("shows the three sources, adding by address picked and NEW", () => {
    const out = render(false);
    expect(out).toMatch(/aria-pressed="true"[^>]*>[\s\S]*?Add by address/);
    expect(out).toContain("NEW");
    expect(out).toContain("Vercel");
    expect(out).toContain("not connected");
    expect(render(true)).toContain("connected");
    expect(out).toContain("Render, Fly, Cloudflare, a VPS agent");
    expect(out).toContain('href="/deploy"');
  });
  it("the host-sync card can't be picked: a disabled card that says Coming later (1.9.1)", () => {
    const out = render();
    const card = out.match(/<button(?:(?!<button)[\s\S])*?Render, Fly, Cloudflare, a VPS agent[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(card).toMatch(/^<button[^>]*\bdisabled=""/);
    expect(card).toMatch(/^<button[^>]*aria-disabled="true"/);
    expect(card).not.toMatch(/aria-pressed/);
    expect(card).toContain("Coming later");
    expect(card).not.toMatch(/>later</);
    expect(out).not.toContain("is a later step");
  });
});

describe("CheckTrack (First check)", () => {
  const titles = ["Reach the address", "First status picture", "Read the repository", "Scan the dependencies", "Add the health monitor"];

  it("while it runs: the first step is current, nothing done", () => {
    const out = renderToStaticMarkup(h(CheckTrack, { steps: null }));
    for (const t of titles) expect(out).toContain(t);
    expect(out).toContain('aria-current="step"');
    expect(out).not.toContain("✓");
  });

  it("when done: a tick or a cross per step, with its detail", () => {
    const out = renderToStaticMarkup(h(CheckTrack, { steps: [
      { title: titles[0], ok: true, detail: "GET https://kasir.example.id/ → Answered 200 in 184 ms." },
      { title: titles[4], ok: false, detail: "/up answered 404: not added" },
    ] }));
    expect(out).toContain("✓");
    expect(out).toContain("×");
    expect(out).toContain("GET https://kasir.example.id/ → Answered 200 in 184 ms.");
    expect(out).toContain("/up answered 404: not added");
    expect(out).not.toContain('aria-current="step"');
  });
});
