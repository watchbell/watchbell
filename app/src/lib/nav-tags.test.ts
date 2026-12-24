import { describe, expect, it } from "vitest";
import type { NavItem } from "@/lib/nav";
import { navTag, RELEASED } from "./nav-tags";

const item = (over: Partial<NavItem> = {}): NavItem => ({ key: "add", label: "Add", href: "/apps/add", icon: "plus", stage: 16, since: "1.9", tag: "new", ...over });
const released = { "1.9": "2026-12-20" };
const day = (n: number) => new Date(Date.UTC(2026, 11, 20 + n, 12, 0, 0));

describe("navTag", () => {
  it("shows the tag from day 0 through day 29", () => {
    expect(navTag(item(), day(0), released)).toBe("new");
    expect(navTag(item({ tag: "updated" }), day(29), released)).toBe("updated");
  });
  it("shows nothing from day 30 on", () => {
    expect(navTag(item(), day(30), released)).toBeNull();
    expect(navTag(item(), day(31), released)).toBeNull();
  });
  it("shows nothing before the release day", () => {
    expect(navTag(item(), day(-1), released)).toBeNull();
  });
  it("shows nothing without a release date, an item tag, or a since", () => {
    expect(navTag(item(), day(0), {})).toBeNull();
    expect(navTag(item({ tag: undefined }), day(0), released)).toBeNull();
    expect(navTag(item({ since: undefined }), day(0), released)).toBeNull();
    expect(navTag(item(), day(0), { "1.9": "not a date" })).toBeNull();
  });
  it("1.9 was released on 24 Dec 2026, so its tags show until 22 Jan 2027", () => {
    expect(RELEASED["1.9"]).toBe("2026-12-24");
    expect(navTag(item(), new Date("2026-12-24T08:00:00Z"))).toBe("new");
    expect(navTag(item(), new Date("2027-01-22T23:59:00Z"))).toBe("new");
    expect(navTag(item(), new Date("2027-01-23T00:00:00Z"))).toBeNull();
  });
});
