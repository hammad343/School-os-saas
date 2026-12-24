// Regenerate src/db/migration-sql.ts from drizzle/*.sql (in order).
// Run after any migration file changes: node scripts/generate-migration-sql.mjs
// The inlined array is what the lazy PGlite migrator runs on first boot;
// the count per migration must match MIGRATION_0001_COUNT etc. in
// src/db/migrate-pglite.ts (update the constant when adding a migration).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "drizzle");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const statements = [];
const perFile = [];
for (const file of files) {
  const sql = readFileSync(join(dir, file), "utf8");
  const parts = sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  perFile.push(`${file}: ${parts.length}`);
  statements.push(...parts);
}
const header = `// SAAS DEPLOY — migrations inlined as string constants, in order:
// ${files.join(" + ")}.
// Split on drizzle's own '--> statement-breakpoint' marker, same split
// the migrator uses. Inlining avoids reading files at runtime: the
// drizzle migrator needs node:fs, which Next 15's Edge compile cannot
// bundle. Regenerate if any migration file changes:
//   node scripts/generate-migration-sql.mjs
// Total statements: ${statements.length} (${perFile.join("; ")}).
export const MIGRATION_STATEMENTS: string[] = [
`;
const body = statements.map((s) => `  ${JSON.stringify(s)},`).join("\n");
writeFileSync(join(root, "src", "db", "migration-sql.ts"), header + body + "\n];\n");
console.log(`wrote src/db/migration-sql.ts: ${statements.length} statements (${perFile.join("; ")})`);
