import { date, index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { busStatusEnum, enquiryStatusEnum, expenseCategoryEnum, moveTypeEnum } from "./enums";
import { schools } from "./schools";
import { students } from "./students";

// Transport ---------------------------------------------------------------
export const transportRoutes = pgTable(
  "transport_routes",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 150 }).notNull(),
    driverName: varchar("driver_name", { length: 200 }).notNull().default(""),
    driverPhone: varchar("driver_phone", { length: 30 }).notNull().default(""),
  },
  (t) => [index("transport_routes_school_idx").on(t.schoolId)],
);

export const routeStops = pgTable(
  "route_stops",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    routeId: integer("route_id")
      .notNull()
      .references(() => transportRoutes.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 150 }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("route_stops_route_idx").on(t.routeId)],
);

export const busStatus = pgTable("bus_status", {
  id: serial("id").primaryKey(),
  schoolId: integer("school_id")
    .notNull()
    .references(() => schools.id, { onDelete: "cascade" }),
  routeId: integer("route_id")
    .notNull()
    .references(() => transportRoutes.id, { onDelete: "cascade" })
    .unique(),
  status: busStatusEnum("status").notNull().default("idle"),
  note: text("note"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Library -----------------------------------------------------------------
export const libraryBooks = pgTable(
  "library_books",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    author: varchar("author", { length: 200 }).notNull().default(""),
    qty: integer("qty").notNull().default(0),
    available: integer("available").notNull().default(0),
  },
  (t) => [index("library_books_school_idx").on(t.schoolId)],
);

export const libraryIssues = pgTable(
  "library_issues",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    bookId: integer("book_id")
      .notNull()
      .references(() => libraryBooks.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    returnedAt: timestamp("returned_at", { withTimezone: true }),
  },
  (t) => [index("library_issues_book_idx").on(t.bookId)],
);

// Admissions enquiries ----------------------------------------------------
export const admissionEnquiries = pgTable(
  "admission_enquiries",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    studentName: varchar("student_name", { length: 200 }).notNull(),
    guardianName: varchar("guardian_name", { length: 200 }).notNull(),
    guardianPhone: varchar("guardian_phone", { length: 30 }).notNull(),
    classApplied: varchar("class_applied", { length: 100 }).notNull(),
    status: enquiryStatusEnum("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("admission_enquiries_school_idx").on(t.schoolId)],
);

// Inventory ----------------------------------------------------------------
export const inventoryItems = pgTable(
  "inventory_items",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    qty: integer("qty").notNull().default(0),
    lowStockAt: integer("low_stock_at").notNull().default(5),
  },
  (t) => [index("inventory_items_school_idx").on(t.schoolId)],
);

export const inventoryMoves = pgTable(
  "inventory_moves",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "cascade" }),
    qty: integer("qty").notNull(),
    type: moveTypeEnum("type").notNull(),
    toWhom: varchar("to_whom", { length: 200 }),
    date: date("date", { mode: "string" }).notNull(),
  },
  (t) => [index("inventory_moves_item_idx").on(t.itemId)],
);

// Expenses -----------------------------------------------------------------
export const expenses = pgTable(
  "expenses",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    category: expenseCategoryEnum("category").notNull(),
    amount: integer("amount").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    note: text("note"),
    receiptRef: varchar("receipt_ref", { length: 100 }),
  },
  (t) => [index("expenses_school_idx").on(t.schoolId)],
);
