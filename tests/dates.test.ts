import { describe, it, expect } from "vitest";
import { dateOnly } from "@/lib/pm/dates";

describe("dateOnly", () => {
  it("parses a date-only string as local midnight, not UTC", () => {
    const d = dateOnly("2026-12-16");
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 11, 16, 0]);
  });
  it("passes full timestamps through", () => {
    expect(dateOnly("2026-12-16T15:00:00.000Z").toISOString()).toBe("2026-12-16T15:00:00.000Z");
  });
});
