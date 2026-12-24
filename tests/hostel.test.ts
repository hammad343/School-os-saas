import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, seedSecondSchool, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { feeBills, hostelAllotments, hostelBeds, students } from "@/db/schema";
import { createFeeHead, generateBills, payBill } from "@/lib/fees";
import { linkParentStudents } from "@/lib/students";
import { buildSchoolDump } from "@/lib/backup";
import { restoreBackup } from "@/lib/restore";
import {
  allotStudent,
  createBed,
  createRoom,
  deleteBed,
  deleteRoom,
  getVacancy,
  HostelError,
  listAllotments,
  updateRoom,
  vacateAllotment,
} from "@/lib/hostel";

/**
 * hostel.test.ts — Hostel module (spec §14, v6).
 * Rooms + beds CRUD, allot/vacate with the double-allotment guard
 * (409 on a second active allotment for the same student or the same
 * bed), vacancy counts (capacity = bed count, derived), parent
 * scoping (own child only), cross-school isolation (row-id trap),
 * hostel fee in billing (added after the concession, collected by
 * the existing payBill), and backup/restore round-trip.
 *
 * NOTE on the race: pg-mem does not enforce FOR UPDATE (proven in
 * P1), so the strict concurrent-allotment guarantee is proven by the
 * real-Postgres smoke (parallel POSTs → one 201, one 409), not here.
 * The unit suite pins the sequential double-allot rejection and the
 * partial-unique-index backstop where pg-mem enforces it.
 */
describe("Hostel — rooms + beds", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
  });

  it("creates a room + beds; duplicate bedNo in the same room is 409", async () => {
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    const b1 = await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    await createBed(db, TEST_SCHOOL_ID, room.id, "B2");
    expect(b1.id).toBeGreaterThan(0);
    await expect(createBed(db, TEST_SCHOOL_ID, room.id, "B1")).rejects.toMatchObject({ status: 409 });
    const v = await getVacancy(db, TEST_SCHOOL_ID);
    expect(v.totalBeds).toBe(2);
    expect(v.freeBeds).toBe(2);
    expect(v.occupiedBeds).toBe(0);
    expect(v.rooms[0].roomName).toBe("Room A");
    expect(v.rooms[0].totalBeds).toBe(2); // capacity is the bed count — derived, never stored
  });

  it("room fee change affects future bills only (update works); delete blocked while beds exist", async () => {
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    await expect(deleteRoom(db, TEST_SCHOOL_ID, room.id)).rejects.toMatchObject({ status: 409 });
    await updateRoom(db, TEST_SCHOOL_ID, room.id, { monthlyFee: 2500 });
    const v = await getVacancy(db, TEST_SCHOOL_ID);
    expect(v.rooms[0].monthlyFee).toBe(2500);
    await expect(updateRoom(db, TEST_SCHOOL_ID, 99999, { monthlyFee: 1 })).rejects.toMatchObject({ status: 404 });
  });

  it("delete bed blocked while occupied, allowed once free", async () => {
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    const bed = await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    const [st] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const a = await allotStudent(db, TEST_SCHOOL_ID, { studentId: st.id, bedId: bed.id }, base.principal);
    await expect(deleteBed(db, TEST_SCHOOL_ID, bed.id)).rejects.toMatchObject({ status: 409 });
    await vacateAllotment(db, TEST_SCHOOL_ID, a.allotmentId, base.principal);
    await deleteBed(db, TEST_SCHOOL_ID, bed.id);
    const v = await getVacancy(db, TEST_SCHOOL_ID);
    expect(v.totalBeds).toBe(0);
  });
});

describe("Hostel — allot / vacate", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let roomId: number;
  let bed1Id: number;
  let bed2Id: number;
  let kidAId: number;
  let kidBId: number;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    roomId = room.id;
    bed1Id = (await createBed(db, TEST_SCHOOL_ID, roomId, "B1")).id;
    bed2Id = (await createBed(db, TEST_SCHOOL_ID, roomId, "B2")).id;
    const [a] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [b] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidAId = a.id;
    kidBId = b.id;
  });

  it("allot occupies the bed; vacancy counts move; double-allot is 409 both ways", async () => {
    const a = await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: bed1Id }, base.principal);
    expect(a.roomId).toBe(roomId);
    let v = await getVacancy(db, TEST_SCHOOL_ID);
    expect(v.occupiedBeds).toBe(1);
    expect(v.freeBeds).toBe(1);
    expect(v.rooms[0].occupiedBeds).toBe(1);
    // Same student, second bed → 409.
    await expect(allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: bed2Id }, base.principal)).rejects.toMatchObject({
      status: 409,
    });
    // Another student, same bed → 409.
    await expect(allotStudent(db, TEST_SCHOOL_ID, { studentId: kidBId, bedId: bed1Id }, base.principal)).rejects.toMatchObject({
      status: 409,
    });
    // Bed still occupied by Kid A only — no silent overwrite.
    const [bed] = await db.select().from(hostelBeds).where(eq(hostelBeds.id, bed1Id));
    expect(bed.status).toBe("occupied");
    const rows = await db.select().from(hostelAllotments).where(eq(hostelAllotments.status, "active"));
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe(a.allotmentId);
    v = await getVacancy(db, TEST_SCHOOL_ID);
    expect(v.occupiedBeds).toBe(1);
  });

  it("vacate frees the bed, stamps toDate in school time, and the bed can be re-allotted", async () => {
    const a = await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: bed1Id }, base.principal);
    const out = await vacateAllotment(db, TEST_SCHOOL_ID, a.allotmentId, base.principal);
    expect(out.toDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const [row] = await db.select().from(hostelAllotments).where(eq(hostelAllotments.id, a.allotmentId));
    expect(row.status).toBe("vacated");
    // pg-mem returns date columns as Date objects; real Postgres/PGlite
    // return the "YYYY-MM-DD" string — compare the date part either way.
    expect(new Date(row.toDate as unknown as string).toISOString().slice(0, 10)).toBe(out.toDate);
    const [bed] = await db.select().from(hostelBeds).where(eq(hostelBeds.id, bed1Id));
    expect(bed.status).toBe("free");
    // Vacating twice is 409.
    await expect(vacateAllotment(db, TEST_SCHOOL_ID, a.allotmentId, base.principal)).rejects.toMatchObject({ status: 409 });
    // The same bed takes a new student now; the old student can take another bed.
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidBId, bedId: bed1Id }, base.principal);
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: bed2Id }, base.principal);
    const v = await getVacancy(db, TEST_SCHOOL_ID);
    expect(v.occupiedBeds).toBe(2);
    expect(v.freeBeds).toBe(0);
  });

  it("allot rejects a wrong-school student and a wrong-school bed (404, row-id trap)", async () => {
    const second = await seedSecondSchool(db);
    const [otherKid] = await db
      .insert(students)
      .values({ schoolId: second.schoolId, classId: base.classAId, name: "Other Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    await expect(allotStudent(db, TEST_SCHOOL_ID, { studentId: otherKid.id, bedId: bed1Id }, base.principal)).rejects.toMatchObject({
      status: 404,
    });
    const otherRoom = await createRoom(db, second.schoolId, { name: "Other Room", monthlyFee: 1000 }, second.principal);
    const otherBed = await createBed(db, second.schoolId, otherRoom.id, "B1");
    await expect(allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: otherBed.id }, base.principal)).rejects.toMatchObject({
      status: 404,
    });
    // School 2 sees zero of school 1's rooms.
    expect(await getVacancy(db, second.schoolId)).toMatchObject({ totalBeds: 1, freeBeds: 1 });
    expect(await getVacancy(db, TEST_SCHOOL_ID)).toMatchObject({ totalBeds: 2, freeBeds: 2 });
  });

  it("parent sees ONLY their linked child's allotment", async () => {
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: bed1Id }, base.principal);
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidBId, bedId: bed2Id }, base.principal);
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidAId]);
    const mine = await listAllotments(db, base.parent);
    expect(mine.length).toBe(1);
    expect(mine[0].studentId).toBe(kidAId);
    expect(mine[0].studentName).toBe("Kid A");
    expect(mine[0].monthlyFee).toBe(2000);
    // Principal sees both; teacher sees both (read-only — writes are route-gated).
    expect((await listAllotments(db, base.principal)).length).toBe(2);
    expect((await listAllotments(db, base.teacher)).length).toBe(2);
  });
});

describe("Hostel — fee in billing", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let kidAId: number;
  let kidBId: number;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    const bed = await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    const [a] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [b] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidAId = a.id;
    kidBId = b.id;
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidAId, bedId: bed.id }, base.principal);
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
  });

  it("allotted student pays tuition + hostel fee; non-allotted pays tuition only", async () => {
    const r = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" }, base.principal);
    expect(r.hostelStudents).toBe(1);
    expect(r.hostelTotal).toBe(2000);
    const [billA] = await db.select().from(feeBills).where(eq(feeBills.studentId, kidAId));
    expect(billA.totalAmount).toBe(5000);
    expect(billA.hostelFeeAmount).toBe(2000);
    const [billB] = await db.select().from(feeBills).where(eq(feeBills.studentId, kidBId));
    expect(billB.totalAmount).toBe(3000);
    expect(billB.hostelFeeAmount).toBe(0);
    // The existing payBill collects the whole bill (hostel included) on the existing series.
    const paid = await payBill(db, TEST_SCHOOL_ID, billA.id, { amount: 5000, method: "cash" }, base.principal);
    expect(paid.receiptNo).toBe("RCP-000001");
    expect(paid.status).toBe("paid");
  });

  it("hostel fee is NOT discounted by the tuition concession", async () => {
    await db
      .update(students)
      .set({ concessionPercent: 10 })
      .where(eq(students.id, kidAId));
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" }, base.principal);
    const [billA] = await db.select().from(feeBills).where(eq(feeBills.studentId, kidAId));
    // 10% off 3000 tuition = 2700, + 2000 hostel (undiscounted) = 4700.
    expect(billA.totalAmount).toBe(4700);
    expect(billA.hostelFeeAmount).toBe(2000);
    expect(billA.discountAmount).toBe(300);
  });

  it("a vacated student gets NO hostel fee in the next month's bill", async () => {
    const [allot] = await db.select().from(hostelAllotments).where(eq(hostelAllotments.studentId, kidAId));
    await vacateAllotment(db, TEST_SCHOOL_ID, allot.id, base.principal);
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" }, base.principal);
    const [billA] = await db.select().from(feeBills).where(eq(feeBills.studentId, kidAId));
    expect(billA.totalAmount).toBe(3000);
    expect(billA.hostelFeeAmount).toBe(0);
  });
});

describe("Hostel — backup / restore", () => {
  // Dumps are HMAC-signed (v3) — the signing key comes from
  // SESSION_SECRET, so the tests set a throwaway one.
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-only-backup-signing-secret";
  });

  it("a dumped allotment restores into a fresh DB", async () => {
    const t1 = makeTestDb();
    const db1 = t1.db;
    const base = await seedBase(db1);
    const room = await createRoom(db1, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    const bed = await createBed(db1, TEST_SCHOOL_ID, room.id, "B1");
    const [st] = await db1
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Restore Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    await allotStudent(db1, TEST_SCHOOL_ID, { studentId: st.id, bedId: bed.id }, base.principal);
    const dump = await buildSchoolDump(db1, TEST_SCHOOL_ID);
    expect(dump.tableCounts.hostel_rooms).toBe(1);
    expect(dump.tableCounts.hostel_beds).toBe(1);
    expect(dump.tableCounts.hostel_allotments).toBe(1);

    const t2 = makeTestDb();
    const db2 = t2.db;
    const result = await restoreBackup(db2, TEST_SCHOOL_ID, dump.content);
    expect(result.rowsRestored.hostel_allotments).toBe(1);
    const restored = await db2.select().from(hostelAllotments).where(eq(hostelAllotments.schoolId, TEST_SCHOOL_ID));
    expect(restored.length).toBe(1);
    expect(restored[0].status).toBe("active");
    expect(restored[0].studentId).toBe(st.id);
    const vacancy = await getVacancy(db2, TEST_SCHOOL_ID);
    expect(vacancy.occupiedBeds).toBe(1);
  });
});
