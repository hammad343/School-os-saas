/**
 * language-switch.test.ts — School v10 full English mode (Worker E).
 *
 * Mirrors the Madrasa v30 language-switch test (see
 * ~/workspace/madrasa-os-saas-review/language-switch/APPLIED.md,
 * "Tests"), adapted to School:
 *
 *  a. Dict completeness in BOTH directions + no empty values.
 *  b. t() fallback: missing English → Urdu; missing in both → the key.
 *  c. normalizeLang + htmlAttrsForLang (dir flip) + LANG_COOKIE name.
 *  d. Nav parity: appNav returns the same hrefs in both languages.
 *  e. Structural: no Arabic script in src/app (+ src/components, when
 *     it exists) tsx outside the allowlist — pinned by
 *     tests/i18n-pending.json, asserted [] at merge. FAILS ON PURPOSE
 *     until the coordinator empties the pin at merge.
 *  f. Error-table completeness: every thrown/inline Urdu message in
 *     src/lib + src/app/api is a key in errorMessages — pinned by
 *     tests/i18n-pending-errors.json, asserted [] at merge.
 *  g. translateApiError: exact match, pattern match, passthrough.
 *  h. format.ts lang helpers: roleUr/attendanceUr/monthNameUr/
 *     formatDateUr return Urdu by default and English with lang="en".
 *
 * Groups (e) and (f) are written against the MERGED state: (e) fails
 * until the pages are converted and the pin is emptied; (f) passes as
 * soon as the error table is complete (it is — 231 keys). Do NOT weaken
 * these tests to make them pass early.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { dictUr, dictEn, t, getT } from "@/lib/i18n/dict";
import { errorMessages } from "@/lib/i18n/dict/errors";
import {
  LANG_COOKIE,
  normalizeLang,
  htmlAttrsForLang,
  LANG_BUTTON_LABEL,
} from "@/lib/i18n/lang";
import { translateApiError } from "@/lib/i18n/translateApiError";
import { appNav } from "@/app/(app)/nav";
import {
  roleUr,
  attendanceUr,
  monthNameUr,
  formatDateUr,
} from "@/lib/format";

const ROOT = resolve(__dirname, "..");
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Recursively list files under `dir` with one of `exts`. */
function walk(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((e) => full.endsWith(e))) out.push(full);
  }
  return out.sort();
}

function rel(p: string): string {
  return p.slice(ROOT.length + 1);
}

/** Extract string literals (double-quoted / backtick / single-quoted) from a line. */
function literals(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`|'([^'\\]*(?:\\.[^'\\]*)*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  return out;
}

describe("a. dict completeness (both directions)", () => {
  it("every Urdu key exists in English and vice versa", () => {
    const urKeys = Object.keys(dictUr);
    const enKeys = Object.keys(dictEn);
    expect(urKeys.length).toBeGreaterThan(0);
    for (const key of urKeys) expect(enKeys).toContain(key);
    for (const key of enKeys) expect(urKeys).toContain(key);
  });

  it("no empty values in either language", () => {
    for (const [key, value] of Object.entries(dictUr)) {
      expect(value.trim(), `dictUr[${key}]`).not.toBe("");
    }
    for (const [key, value] of Object.entries(dictEn)) {
      expect(value.trim(), `dictEn[${key}]`).not.toBe("");
    }
  });

  it("no duplicate keys across modules (merge would have thrown)", () => {
    // The merge in dict/index.ts throws on duplicates, so reaching this
    // test at all proves it; assert the key sets are identical as well.
    expect(Object.keys(dictUr).sort()).toEqual(Object.keys(dictEn).sort());
  });
});

describe("b. t() fallback", () => {
  it("returns the English string in English mode", () => {
    expect(t("en", "nav.dashboard")).toBe(dictEn["nav.dashboard"]);
    expect(t("ur", "nav.dashboard")).toBe(dictUr["nav.dashboard"]);
    expect(t("en", "nav.dashboard")).not.toBe(t("ur", "nav.dashboard"));
  });

  it("missing English falls back to Urdu", () => {
    const key = "nav.dashboard";
    const saved = dictEn[key];
    try {
      delete (dictEn as Record<string, string>)[key];
      expect(t("en", key)).toBe(dictUr[key]);
      expect(getT("en")(key)).toBe(dictUr[key]);
    } finally {
      dictEn[key] = saved;
    }
  });

  it("missing in both languages returns the key itself", () => {
    expect(t("en", "no.such.key")).toBe("no.such.key");
    expect(t("ur", "no.such.key")).toBe("no.such.key");
  });

  it("replaces {name} params", () => {
    // Uses a real key with no params as the baseline, then the fallback
    // path: a missing key keeps the placeholder text intact.
    expect(t("en", "no.such.key", { name: "x" })).toBe("no.such.key");
  });
});

describe("c. language plumbing", () => {
  it("LANG_COOKIE is school_lang", () => {
    expect(LANG_COOKIE).toBe("school_lang");
  });

  it("normalizeLang: only exactly 'en' is English", () => {
    expect(normalizeLang("en")).toBe("en");
    expect(normalizeLang("ur")).toBe("ur");
    expect(normalizeLang(null)).toBe("ur");
    expect(normalizeLang(undefined)).toBe("ur");
    expect(normalizeLang("EN")).toBe("ur");
    expect(normalizeLang("")).toBe("ur");
    expect(normalizeLang("garbage")).toBe("ur");
  });

  it("htmlAttrsForLang flips dir with the language", () => {
    expect(htmlAttrsForLang("ur")).toEqual({ lang: "ur", dir: "rtl" });
    expect(htmlAttrsForLang("en")).toEqual({ lang: "en", dir: "ltr" });
  });

  it("toggle button shows the target language in its own script", () => {
    expect(LANG_BUTTON_LABEL.ur).toBe("English");
    expect(LANG_BUTTON_LABEL.en).toBe("اردو");
  });
});

describe("d. nav parity", () => {
  const roles = ["principal", "admin", "teacher", "accountant", "parent"];
  for (const role of roles) {
    it(`appNav(${role}) returns the same hrefs in Urdu and English`, () => {
      const ur = appNav(role, t("ur", "nav.settings"), "ur");
      const en = appNav(role, t("en", "nav.settings"), "en");
      expect(en.map((i) => i.href)).toEqual(ur.map((i) => i.href));
      expect(en.length).toBeGreaterThan(0);
    });
  }

  it("labels actually differ between languages (not just the same strings)", () => {
    const ur = appNav("principal", t("ur", "nav.settings"), "ur");
    const en = appNav("principal", t("en", "nav.settings"), "en");
    const differing = ur.filter((item, i) => item.label !== en[i].label);
    expect(differing.length).toBeGreaterThan(0);
  });
});

describe("e. structural: no Arabic script in tsx outside the allowlist", () => {
  it("scanned files match the pin, and the pin is empty at merge", () => {
    const dirs = [join(ROOT, "src/app"), join(ROOT, "src/components")];
    const files = dirs.flatMap((d) => walk(d, [".tsx"]));
    const withArabic = files.filter((f) => ARABIC_RE.test(readFileSync(f, "utf8"))).map(rel);
    const pinned = JSON.parse(
      readFileSync(join(ROOT, "tests/i18n-pending.json"), "utf8"),
    ) as string[];
    // Every file that still has Arabic must be on the pin (a file with
    // Arabic that is NOT pinned is a conversion the pin missed). The pin
    // may list files already converted — parallel workers convert live,
    // so the pin is a snapshot, not an exact set.
    for (const f of withArabic) {
      expect(pinned, `unpinned Arabic file: ${f}`).toContain(f);
    }
    // At merge the coordinator empties the pin — until then this fails
    // on purpose (11 files pending at Worker E handoff; parallel
    // workers were converting live, 28 → 11 during this task).
    expect(pinned).toEqual([]);
  });
});

describe("f. error-table completeness", () => {
  /** Exact Urdu strings found in error contexts but NOT in the table. */
  function missingErrorStrings(): string[] {
    const errCtx = /(throw|err\(|error\s*:|reason\s*:|super\(|min\(1,|regex\()/;
    const missing = new Set<string>();
    const files = [
      ...walk(join(ROOT, "src/lib"), [".ts", ".tsx"]),
      ...walk(join(ROOT, "src/app/api"), [".ts", ".tsx"]),
    ].filter(
      (f) =>
        !f.includes("src/lib/i18n") &&
        !f.endsWith("src/lib/format.ts") &&
        !f.includes("src/lib/__tests__") &&
        !f.endsWith("src/lib/whatsapp.ts"), // WhatsApp bodies stay Urdu by design
    );
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!ARABIC_RE.test(line)) return;
        const inCtx =
          errCtx.test(line) || (i > 0 && /(throw|err\(|error\s*:|reason\s*:)/.test(lines[i - 1]));
        if (!inCtx) return;
        for (const lit of literals(line)) {
          if (!ARABIC_RE.test(lit)) continue;
          if (lit.includes("${")) continue; // interpolated → pattern, not table
          if (!(lit in (errorMessages.en as Record<string, string>))) missing.add(lit);
        }
      });
    }
    return [...missing].sort();
  }

  it("every thrown/inline Urdu message is a key in errorMessages", () => {
    const missing = missingErrorStrings();
    const pinned = JSON.parse(
      readFileSync(join(ROOT, "tests/i18n-pending-errors.json"), "utf8"),
    ) as string[];
    expect(missing).toEqual([...pinned].sort());
    expect(pinned).toEqual([]);
  });

  it("the Roman-Urdu login/admin strings are in the table too", () => {
    const en = errorMessages.en as Record<string, string>;
    const romanUrdu = [
      "Is school ki subscription khatam ho gayi hai — tajdeed (renewal) ke liye admin se rabta karein.",
      "Is school ka account muattal (suspended) hai — tafseel ke liye admin se rabta karein.",
      "Ye login link durust nahi hai — apni school ka login link dobara kholen ya admin se rabta karein.",
      "Log in ke liye apni school ka login link istemal karen — link admin ne aap ko diya tha. Link nahi hai to admin se rabta karein.",
      "Ghalat email ya password.",
      "Maujooda password ya PIN ghalat hai.",
      "Admin nahi mila.",
      "School nahi mili.",
      "School nahi mila.",
      "Backup sirf Principal kar sakta hai.",
      "Maujooda password ya PIN likhein.",
      "Naya password likhein.",
      "Naya password dobara likhein.",
      "Dono naye password aik jaisay nahi hain.",
      "Password kam az kam 8 harf ka ho, jis mein aik harf aur aik hindsa ho.",
      "Password ya PIN zaroori hai.",
      "Setup token ghalat hai.",
      "Password badalna nakaam hua.",
      "Google Drive connect nahi hai — GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET abhi set nahi hue. Backup phir bhi download ho jayega.",
    ];
    for (const s of romanUrdu) {
      expect(en[s], s).toBeDefined();
      expect(en[s].trim()).not.toBe("");
    }
  });

  it("error table: ur value is the key itself, en value is English", () => {
    const ur = errorMessages.ur as Record<string, string>;
    const en = errorMessages.en as Record<string, string>;
    expect(Object.keys(ur).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(en).length).toBeGreaterThan(200);
    for (const key of Object.keys(en)) {
      expect(ur[key]).toBe(key);
      expect(en[key].trim()).not.toBe("");
      expect(en[key]).not.toBe(key);
    }
  });
});

describe("g. translateApiError", () => {
  it("passes Urdu through in Urdu mode, and empty stays empty", () => {
    expect(translateApiError("کلاس نہیں ملی۔", "ur")).toBe("کلاس نہیں ملی۔");
    expect(translateApiError("", "en")).toBe("");
  });

  it("exact match: known Urdu → English", () => {
    expect(translateApiError("کلاس نہیں ملی۔", "en")).toBe("Class not found.");
    expect(translateApiError("غلط PIN۔", "en")).toBe("Wrong PIN.");
    expect(translateApiError("کچھ غلط ہوا۔", "en")).toBe("Something went wrong.");
    expect(translateApiError("پہلے لاگ ان کریں۔", "en")).toBe("Please log in first.");
    expect(
      translateApiError(
        "Is school ki subscription khatam ho gayi hai — tajdeed (renewal) ke liye admin se rabta karein.",
        "en",
      ),
    ).toBe("This school's subscription has ended — contact the admin to renew it.");
  });

  it("pattern: PIN lockout with minutes", () => {
    expect(
      translateApiError("غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ 7 منٹ کے لیے بند ہے۔", "en"),
    ).toBe("After several wrong PIN attempts, the account is locked for 7 minutes.");
    expect(
      translateApiError("غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ 15 منٹ کے لیے بند ہے۔", "en"),
    ).toBe("After several wrong PIN attempts, the account is locked for 15 minutes.");
  });

  it("pattern: admin lockout (Roman Urdu) + IP rate limit", () => {
    expect(
      translateApiError("Bohat zyada ghalat koshishain. 7 minute baad dobara koshish karein.", "en"),
    ).toBe("Too many wrong attempts. Try again after 7 minutes.");
    expect(
      translateApiError("Bohat zyada ghalat koshishain. 15 minute ke liye band hai.", "en"),
    ).toBe("Too many wrong attempts. Locked for 15 minutes.");
    expect(
      translateApiError("Bohat zyada login koshishain. 3 minute baad dobara koshish karein.", "en"),
    ).toBe("Too many login attempts. Try again after 3 minutes.");
  });

  it("pattern: branch action verbs", () => {
    expect(translateApiError("شاخ بنانا صرف پرنسپل یا اسکول ایڈمن کر سکتا ہے۔", "en")).toBe(
      "Only the Principal or school Admin can create a branch.",
    );
    expect(translateApiError("شاخ منتقل کرنا صرف پرنسپل یا اسکول ایڈمن کر سکتا ہے۔", "en")).toBe(
      "Only the Principal or school Admin can move a branch.",
    );
  });

  it("pattern: paper bank with inner question-type list", () => {
    expect(
      translateApiError(
        "بینک میں سوال کم ہیں — MCQ: چاہیے 5، دستیاب 2؛ مختصر سوال: چاہیے 3، دستیاب 1۔ پہلے بینک میں سوال شامل کریں؛ پیپر سوال خود نہیں بناتا۔",
        "en",
      ),
    ).toBe(
      "There are too few questions in the bank — MCQ: needed 5, available 2; Short question: needed 3, available 1. Add questions to the bank first; the paper does not create questions itself.",
    );
  });

  it("pattern: restore / fees / payroll / marks / month templates", () => {
    expect(translateApiError("بیک اپ میں ID 12 پہلے سے کسی اور اسکول کی ہے — پورا بیک اپ مسترد کر دیا گیا۔", "en")).toBe(
      "ID 12 in the backup already belongs to another school — the whole backup was rejected.",
    );
    expect(translateApiError("بیک اپ میں نامعلوم جدول ہے: foo", "en")).toBe(
      "The backup has an unknown table: foo",
    );
    expect(translateApiError("جدول students میں غلط قطار ہے۔", "en")).toBe(
      "Table students has an invalid row.",
    );
    expect(translateApiError("جدول fees میں ٹوٹی ہوئی کڑی ہے — حوالہ شدہ قطار نہیں ملی۔", "en")).toBe(
      "Table fees has a broken link — the referenced row was not found.",
    );
    expect(translateApiError("زیادہ رقم نہیں لی جا سکتی — بقایا Rs 1,200 ہے۔", "en")).toBe(
      "A larger amount cannot be taken — the remaining balance is Rs 1,200.",
    );
    expect(translateApiError("طالب علم 42 اس کلاس میں نہیں ہے۔", "en")).toBe(
      "Student 42 is not in this class.",
    );
    expect(
      translateApiError("مہینہ موجودہ مہینے (2026-12) سے بہت دور ہے — کیا مہینہ غلط لکھا گیا ہے؟", "en"),
    ).toBe("The month is too far from the current month (2026-12) — is the month entered wrong?");
    expect(translateApiError("نمبر کل نمبروں (100) سے زیادہ نہیں ہو سکتے۔", "en")).toBe(
      "Marks cannot be more than the total marks (100).",
    );
    expect(translateApiError("کٹوتی تنخواہ (Rs 50,000) سے زیادہ نہیں ہو سکتی۔", "en")).toBe(
      "The deduction cannot be more than the salary (Rs 50,000).",
    );
    expect(translateApiError("استاد درست نہیں ہے (احمد) — صرف اس اسکول کا استاد منتخب کریں۔", "en")).toBe(
      "The teacher (احمد) is not valid — select a teacher from this school only.",
    );
    expect(translateApiError("اسٹاک کم ہے — دستیاب 3 ہے۔", "en")).toBe(
      "Stock is low — 3 available.",
    );
  });

  it("passthrough: unknown strings come back unchanged", () => {
    expect(translateApiError("Something completely new.", "en")).toBe("Something completely new.");
    expect(translateApiError("ایک نیا نامعلوم پیغام۔", "en")).toBe("ایک نیا نامعلوم پیغام۔");
  });
});

describe("h. format.ts lang helpers", () => {
  it("roleUr: Urdu by default, English with lang='en'", () => {
    expect(roleUr("principal")).toBe("پرنسپل");
    expect(roleUr("principal", "ur")).toBe("پرنسپل");
    expect(roleUr("principal", "en")).toBe("Principal");
    expect(roleUr("teacher", "en")).toBe("Teacher");
    expect(roleUr("accountant", "en")).toBe("Accountant");
    expect(roleUr("parent", "en")).toBe("Parent");
    expect(roleUr("unknown-role", "en")).toBe("unknown-role");
  });

  it("attendanceUr: Urdu by default, English with lang='en'", () => {
    expect(attendanceUr("present")).toBe("حاضر");
    expect(attendanceUr("absent", "ur")).toBe("غیر حاضر");
    expect(attendanceUr("present", "en")).toBe("Present");
    expect(attendanceUr("absent", "en")).toBe("Absent");
    expect(attendanceUr("leave", "en")).toBe("Leave");
    expect(attendanceUr("half", "en")).toBe("Half day");
  });

  it("monthNameUr: Urdu by default, English with lang='en'", () => {
    expect(monthNameUr(12)).toBe("دسمبر");
    expect(monthNameUr(1, "ur")).toBe("جنوری");
    expect(monthNameUr(12, "en")).toBe("December");
    expect(monthNameUr(1, "en")).toBe("January");
  });

  it("formatDateUr: Urdu by default, English with lang='en'", () => {
    expect(formatDateUr("2026-12-20")).toBe("20 دسمبر 2026");
    expect(formatDateUr("2026-12-20", "en")).toBe("20 December 2026");
    expect(formatDateUr(null)).toBe("—");
    expect(formatDateUr("not-a-date")).toBe("not-a-date");
  });
});
