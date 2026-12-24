// School OS SaaS — Drizzle enums (Postgres). Money is integer PKR.
import { pgEnum } from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["principal", "admin", "teacher", "accountant", "parent"]);
export const studentStatusEnum = pgEnum("student_status", ["active", "alumni", "left"]);
export const billStatusEnum = pgEnum("bill_status", ["unpaid", "partial", "paid", "carried"]);
export const paymentMethodEnum = pgEnum("payment_method", ["jazzcash", "easypaisa", "onebill", "raast", "bank", "cash"]);
export const attendanceStatusEnum = pgEnum("attendance_status", ["present", "absent", "leave", "half"]);
export const leaveTypeEnum = pgEnum("leave_type", ["sick", "casual", "annual"]);
export const leaveStatusEnum = pgEnum("leave_status", ["pending", "approved", "rejected"]);
export const biseStatusEnum = pgEnum("bise_status", ["ready", "incomplete", "submitted"]);
export const questionTypeEnum = pgEnum("question_type", ["mcq", "short", "long"]);
export const difficultyEnum = pgEnum("difficulty", ["easy", "medium", "hard"]);
// NOTE: the Postgres type name is bus_status_state (NOT bus_status) — a
// table named bus_status already creates a composite type of that name.
export const busStatusEnum = pgEnum("bus_status_state", ["at_school", "departed", "at_stop", "dropped", "idle"]);
export const audienceEnum = pgEnum("audience", ["all", "parents", "teachers", "students"]);
export const enquiryStatusEnum = pgEnum("enquiry_status", ["pending", "approved", "rejected"]);
export const expenseCategoryEnum = pgEnum("expense_category", ["bijli", "rent", "maintenance", "stationery", "other"]);
export const moveTypeEnum = pgEnum("move_type", ["in", "out"]);
/** Hostel bed status (spec §14): free = no active allotment, occupied = one active allotment. */
export const bedStatusEnum = pgEnum("bed_status", ["free", "occupied"]);
/** Hostel allotment status (spec §14): active = student lives on the bed now, vacated = left (toDate set). */
export const allotmentStatusEnum = pgEnum("allotment_status", ["active", "vacated"]);
/** SaaS school subscription status (spec §6). No payment gateway — the super-admin flips status manually. */
export const schoolStatusEnum = pgEnum("school_status", ["trial", "active", "suspended", "expired"]);
