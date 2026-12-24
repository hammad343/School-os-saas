import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { schools } from "@/db/schema";
import {
  currentMonthInTimezone,
  getSchoolTimezone,
  isValidTimezone,
  todayForSchool,
  todayInTimezone,
} from "@/lib/dates";

/**
 * timezone-p2.test.ts — P2 per-school timezone (Claude fix note §P2).
 * `schools.timezone` existed since migration 0001 but NOTHING read it —
 * every date default used server local time. The midnight-rollover
 * cases pin the fix: at 19:30 UTC it is already tomorrow in Karachi
 * (00:30) but still today in UTC / yesterday in New York.
 */
describe("P2 timezone: dates follow the school's timezone, not the server", () => {
  it("midnight rollover: 19:30 UTC is already tomorrow in Karachi", () => {
    const now = new Date("2026-12-22T19:30:00Z");
    expect(todayInTimezone("Asia/Karachi", now)).toBe("2026-12-23");
    expect(todayInTimezone("UTC", now)).toBe("2026-12-22");
    expect(todayInTimezone("America/New_York", now)).toBe("2026-12-22");
  });

  it("month rollover: 19:30 UTC on Nov 30 is December in Karachi", () => {
    const now = new Date("2026-11-30T19:30:00Z");
    expect(currentMonthInTimezone("Asia/Karachi", now)).toBe("2026-12");
    expect(currentMonthInTimezone("UTC", now)).toBe("2026-11");
  });

  it("isValidTimezone accepts IANA names and rejects the rest", () => {
    expect(isValidTimezone("Asia/Karachi")).toBe(true);
    expect(isValidTimezone("America/New_York")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
    expect(isValidTimezone("Not/AZone")).toBe(false);
    expect(isValidTimezone("")).toBe(false);
    expect(isValidTimezone(null)).toBe(false);
    expect(isValidTimezone(42)).toBe(false);
  });

  it("invalid timezone falls back to Asia/Karachi", () => {
    const now = new Date("2026-12-22T19:30:00Z");
    expect(todayInTimezone("Bogus/Zone", now)).toBe("2026-12-23");
  });

  it("getSchoolTimezone: stored value wins, invalid falls back to the default", async () => {
    const { db } = makeTestDb();
    // Seeded school carries the column default (Asia/Karachi) — the
    // column is NOT NULL, so "missing" is the default itself.
    expect(await getSchoolTimezone(db, TEST_SCHOOL_ID)).toBe("Asia/Karachi");

    await db.update(schools).set({ timezone: "America/New_York" }).where(eq(schools.id, TEST_SCHOOL_ID));
    expect(await getSchoolTimezone(db, TEST_SCHOOL_ID)).toBe("America/New_York");

    await db.update(schools).set({ timezone: "Bogus/Zone" }).where(eq(schools.id, TEST_SCHOOL_ID));
    expect(await getSchoolTimezone(db, TEST_SCHOOL_ID)).toBe("Asia/Karachi");
  });

  it("todayForSchool uses the school's timezone end to end", async () => {
    const { db } = makeTestDb();
    await db.update(schools).set({ timezone: "America/New_York" }).where(eq(schools.id, TEST_SCHOOL_ID));
    // 04:30 UTC on Dec 23 = 23:30 Dec 22 in New York.
    expect(await todayForSchool(db, TEST_SCHOOL_ID, new Date("2026-12-23T04:30:00Z"))).toBe("2026-12-22");
    await db.update(schools).set({ timezone: "Asia/Karachi" }).where(eq(schools.id, TEST_SCHOOL_ID));
    expect(await todayForSchool(db, TEST_SCHOOL_ID, new Date("2026-12-23T04:30:00Z"))).toBe("2026-12-23");
  });
});
