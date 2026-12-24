import { describe, expect, it } from "vitest";
import {
  applyConcession,
  attendanceStats,
  billStatus,
  billTotal,
  discountOf,
  nextSeries,
  payrollNet,
  seriesNumber,
} from "@/lib/math";
import {
  biseIsReady,
  biseMissing,
  generateTimetable,
  isHardSubject,
  missingPaperTypes,
  paperTotalMarks,
  percentOf,
  rankMerit,
  reportTotals,
} from "@/lib/academics";

describe("exact math (CONTRACT §7)", () => {
  it("concession: percent first, then fixed, floor 0", () => {
    expect(applyConcession(3000, { percent: 10 })).toBe(2700);
    expect(applyConcession(8500, { percent: 10 })).toBe(7650);
    expect(applyConcession(4000, { fixed: 500 })).toBe(3500);
    expect(applyConcession(3000, { percent: 10, fixed: 500 })).toBe(2200);
    expect(applyConcession(100, { fixed: 500 })).toBe(0);
    expect(applyConcession(100, { percent: 100 })).toBe(0);
  });

  it("discountOf is the concession amount", () => {
    expect(discountOf(3000, 2700)).toBe(300);
    expect(discountOf(1000, 1000)).toBe(0);
  });

  it("bill total = heads + fine + arrears - discount, never negative", () => {
    expect(billTotal(2700, 100, 500, 0)).toBe(3300);
    expect(billTotal(1000, 0, 0, 2000)).toBe(0);
  });

  it("bill status flips at paid / partial / unpaid", () => {
    expect(billStatus(1000, 0)).toBe("unpaid");
    expect(billStatus(1000, 400)).toBe("partial");
    expect(billStatus(1000, 1000)).toBe("paid");
  });

  it("payroll net = base - absent - advance", () => {
    expect(payrollNet(26000, 2500, 1000)).toBe(22500);
    expect(payrollNet(5000, 4000, 2000)).toBe(0);
  });

  it("attendance %: leave excluded, half = 0.5, 75% boundary", () => {
    const s = attendanceStats([
      { status: "present" },
      { status: "absent" },
      { status: "half" },
      { status: "leave" },
    ]);
    expect(s.percent).toBe(50);
    expect(s.counted).toBe(3);
    expect(s.flagged).toBe(true);

    const exact75 = attendanceStats([
      { status: "present" },
      { status: "present" },
      { status: "present" },
      { status: "absent" },
    ]);
    expect(exact75.percent).toBe(75);
    expect(exact75.flagged).toBe(false); // exactly 75% is NOT flagged

    const below = attendanceStats([
      { status: "present" },
      { status: "present" },
      { status: "absent" },
      { status: "absent" },
    ]);
    expect(below.flagged).toBe(true);

    const empty = attendanceStats([]);
    expect(empty.percent).toBe(100);
    expect(empty.flagged).toBe(false);
  });

  it("series numbers restart per school via nextSeries/seriesNumber", () => {
    expect(nextSeries("CH", 0)).toBe("CH-000001");
    expect(nextSeries("RCP", 41)).toBe("RCP-000042");
    expect(seriesNumber("CH-000001")).toBe(1);
    expect(seriesNumber("RCP-000042")).toBe(42);
  });
});

describe("academics generators", () => {
  it("timetable: no teacher/class/room double-booking, hard subjects in periods 1-2", () => {
    const res = generateTimetable(
      [
        { name: "Math", weekly: 4, teacherId: 1, room: "R1" },
        { name: "Science", weekly: 3, teacherId: 2, room: "R2" },
        { name: "Urdu", weekly: 3, teacherId: 3, room: "R3" },
      ],
      { days: 5, periodsPerDay: 6 },
    );
    expect(res.unplaced).toBe(0);
    expect(res.placements).toHaveLength(10);
    // No class cell used twice
    const cells = new Set(res.placements.map((p) => `${p.day}-${p.period}`));
    expect(cells.size).toBe(res.placements.length);
    // No teacher twice in one slot
    const teacherSlots = new Set(res.placements.map((p) => `${p.teacherId}-${p.day}-${p.period}`));
    expect(teacherSlots.size).toBe(res.placements.length);
    // Hard subjects prefer periods 1-2
    const hard = res.placements.filter((p) => isHardSubject(p.subject));
    expect(hard.every((p) => p.period <= 2)).toBe(true);
    // Occupied slots from other classes block placement
    const blocked = generateTimetable(
      [{ name: "Math", weekly: 6, teacherId: 9, room: "R9" }],
      { days: 1, periodsPerDay: 2, occupied: [{ teacherId: 9, day: 0, period: 1, room: "R9" }] },
    );
    expect(blocked.unplaced).toBeGreaterThan(0);
    expect(blocked.unplacedBySubject.Math).toBe(blocked.unplaced);
  });

  it("paper generator: short-bank error names the missing type", () => {
    const missing = missingPaperTypes({ mcq: 2, short: 1, long: 0 }, { mcq: 5, short: 1, long: 0 });
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain("MCQ");
    expect(missing[0]).toContain("5");
    expect(missing[0]).toContain("2");
    expect(missingPaperTypes({ mcq: 5, short: 5, long: 5 }, { mcq: 5, short: 5, long: 5 })).toEqual([]);
    expect(paperTotalMarks([{ marks: 2 }, { marks: 5 }, { marks: 10 }])).toBe(17);
  });

  it("merit list ranks by percent, then obtained, then name", () => {
    const rows = rankMerit([
      { studentId: 1, name: "B", rollNo: "2", obtained: 80, total: 100 },
      { studentId: 2, name: "A", rollNo: "1", obtained: 90, total: 100 },
      { studentId: 3, name: "C", rollNo: "3", obtained: 40, total: 100 },
    ]);
    expect(rows.map((r) => r.studentId)).toEqual([2, 1, 3]);
    expect(rows[0].rank).toBe(1);
    expect(rows[0].percent).toBe(90);
  });

  it("report totals + percent", () => {
    expect(percentOf(45, 50)).toBe(90);
    expect(percentOf(0, 0)).toBe(0);
    const totals = reportTotals([
      { obtained: 40, totalMarks: 50 },
      { obtained: 30, totalMarks: 50 },
    ]);
    expect(totals.obtained).toBe(70);
    expect(totals.total).toBe(100);
    expect(totals.percent).toBe(70);
  });

  it("BISE readiness names the missing fields", () => {
    const incomplete = { dob: null, bForm: null };
    expect(biseIsReady(incomplete)).toBe(false);
    expect(biseMissing(incomplete).length).toBeGreaterThan(0);
    const ready = { dob: "2015-01-01", bForm: "12345" };
    expect(biseIsReady(ready)).toBe(true);
    expect(biseMissing(ready)).toEqual([]);
  });
});
