import { date, index, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { audienceEnum } from "./enums";
import { schools } from "./schools";
import { users } from "./users";

/** Notices — announcements to all / parents / teachers / students. */
export const notices = pgTable(
  "notices",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    text: text("text").notNull(),
    audience: audienceEnum("audience").notNull().default("all"),
    date: date("date", { mode: "string" }).notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("notices_school_idx").on(t.schoolId)],
);
