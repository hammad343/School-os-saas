/**
 * School OS SaaS — Drizzle schema. ONE source of truth.
 *
 * Every table carries school_id (multi-tenant SaaS — a row belongs to
 * exactly one school). `schools` IS the tenants table (spec §1).
 * Amounts are integer PKR. All fee/payroll math goes through
 * src/lib/math.ts — never inline arithmetic in a route (CONTRACT rule 1).
 */
export * from "./enums";
export * from "./schools";
export * from "./branches";
export * from "./drive";
export * from "./users";
export * from "./students";
export * from "./attendance";
export * from "./fees";
export * from "./fee-counters";
export * from "./audit";
export * from "./staff";
export * from "./academics";
export * from "./ops";
export * from "./notices";
export * from "./hostel";
