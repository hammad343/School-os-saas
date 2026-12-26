import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, seedSecondSchool, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { classes, paperQuestions, papers, questionBank } from "@/db/schema";
import { getT } from "@/lib/i18n/dict";
import type { CurrentUser } from "@/lib/auth";

// The routes read the session through requireUser; the mock lets each
// test pick the acting user. (Name must start with `mock` for
// vi.mock's factory to reference it.)
let mockCurrentUser: CurrentUser | null = null;

vi.mock("@/lib/auth", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...orig,
    requireUser: async () => {
      if (!mockCurrentUser) throw new orig.UnauthorizedError("not signed in");
      return mockCurrentUser;
    },
    getCurrentUser: async () => mockCurrentUser,
  };
});

// Imported AFTER the mock so the routes read the mocked session.
import { POST as addQuestion } from "@/app/api/question-bank/route";
import { POST as generatePaper } from "@/app/api/papers/generate/route";

/**
 * papers-filters-v13.test.ts — School OS SaaS v13, chapter + class
 * filter for the paper generator (owner-ordered "Mery tab Waly KR do
 * sary", 25 Dec 2026).
 *
 * Before v13 the generator filtered the bank by schoolId + subject
 * ONLY: chapter was stored on questions but never used, and questions
 * carried no class at all — a Class 5 paper could pull a Class 6
 * question. v13:
 * - questionBank gains nullable classId (migration 0007; NULL =
 *   applies to every class — the backfill for all pre-v13 questions);
 * - the add-question form gains an optional class tag;
 * - the generate form gains an optional chapter select (chapters taken
 *   from the bank); the paper's own classId filters the bank
 *   (untagged questions serve every class, a tagged question only its
 *   own class's paper);
 * - the short-bank check runs on the FILTERED pool, so a chapter/class
 *   with too few questions errors instead of picking outside the
 *   filter; with no chapter given and all questions untagged the pick
 *   is exactly the v12 behaviour.
 */
describe("v13 chapter + class filter for the paper generator", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
  });

  async function post(
    handler: (req: Request) => Promise<Response>,
    url: string,
    user: CurrentUser,
    body: Record<string, unknown>,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    mockCurrentUser = user;
    const res = await handler(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, data };
  }

  async function seedQ(fields: {
    subject?: string;
    chapter?: string;
    classId?: number | null;
    type?: "mcq" | "short" | "long";
    marks?: number;
    text: string;
  }): Promise<number> {
    const [row] = await db
      .insert(questionBank)
      .values({
        schoolId: TEST_SCHOOL_ID,
        subject: fields.subject ?? "Maths",
        chapter: fields.chapter ?? "",
        classId: fields.classId ?? null,
        type: fields.type ?? "mcq",
        marks: fields.marks ?? 5,
        difficulty: "medium",
        questionText: fields.text,
        answerKey: "",
      })
      .returning({ id: questionBank.id });
    return row.id;
  }

  /** Question texts picked for a paper (order-free). */
  async function pickedTexts(paperId: number): Promise<string[]> {
    const rows = await db
      .select({ text: questionBank.questionText })
      .from(paperQuestions)
      .innerJoin(questionBank, eq(paperQuestions.questionId, questionBank.id))
      .where(eq(paperQuestions.paperId, paperId));
    return rows.map((r) => r.text).sort();
  }

  function genBody(over: Record<string, unknown> = {}) {
    return {
      title: "Test Paper",
      subject: "Maths",
      classId: base.classAId,
      mcqCount: 1,
      shortCount: 0,
      longCount: 0,
      ...over,
    };
  }

  // ---------------------------------------------------------- add-question
  describe("add-question class tag", () => {
    it("no classId stores NULL (applies to every class)", async () => {
      const { status, data } = await post(addQuestion, "http://test/api/question-bank", base.principal, {
        subject: "Maths",
        questionText: "Untagged Q",
        type: "mcq",
        marks: 5,
      });
      expect(status).toBe(201);
      const [row] = await db.select().from(questionBank).where(eq(questionBank.id, data.questionId as number));
      expect(row.classId).toBeNull();
    });

    it("a classId stores the tag", async () => {
      const { status, data } = await post(addQuestion, "http://test/api/question-bank", base.principal, {
        subject: "Maths",
        questionText: "Tagged Q",
        type: "mcq",
        marks: 5,
        classId: base.classAId,
      });
      expect(status).toBe(201);
      const [row] = await db.select().from(questionBank).where(eq(questionBank.id, data.questionId as number));
      expect(row.classId).toBe(base.classAId);
    });

    it("an unknown classId is 404 and writes nothing", async () => {
      const before = (await db.select().from(questionBank)).length;
      const { status, data } = await post(addQuestion, "http://test/api/question-bank", base.principal, {
        subject: "Maths",
        questionText: "Bad class Q",
        type: "mcq",
        marks: 5,
        classId: 99999,
      });
      expect(status).toBe(404);
      expect(data.error).toBe("کلاس نہیں ملی۔");
      expect((await db.select().from(questionBank)).length).toBe(before);
    });

    it("a class from ANOTHER school is 404 (row-id trap: no leak)", async () => {
      const other = await seedSecondSchool(db);
      const [cls] = await db
        .insert(classes)
        .values({ schoolId: other.schoolId, name: "Class 1", section: "" })
        .returning({ id: classes.id });
      const { status } = await post(addQuestion, "http://test/api/question-bank", base.principal, {
        subject: "Maths",
        questionText: "Other school class Q",
        type: "mcq",
        marks: 5,
        classId: cls.id,
      });
      expect(status).toBe(404);
    });

    it("a teacher may NOT tag a class they do not teach (403); their own class is fine", async () => {
      const denied = await post(addQuestion, "http://test/api/question-bank", base.teacher, {
        subject: "Maths",
        questionText: "Not my class Q",
        type: "mcq",
        marks: 5,
        classId: base.classBId,
      });
      expect(denied.status).toBe(403);
      expect(denied.data.error).toBe("یہ کلاس آپ کی نہیں ہے۔");
      const allowed = await post(addQuestion, "http://test/api/question-bank", base.teacher, {
        subject: "Maths",
        questionText: "My class Q",
        type: "mcq",
        marks: 5,
        classId: base.classAId,
      });
      expect(allowed.status).toBe(201);
    });

    it("the accountant still cannot add questions at all (role gate unchanged)", async () => {
      const { status } = await post(addQuestion, "http://test/api/question-bank", base.accountant, {
        subject: "Maths",
        questionText: "Accountant Q",
        type: "mcq",
        marks: 5,
      });
      expect(status).toBe(403);
    });
  });

  // ---------------------------------------------------------- chapter filter
  describe("generate chapter filter", () => {
    beforeEach(async () => {
      await seedQ({ chapter: "Ch6", text: "M6-1" });
      await seedQ({ chapter: "Ch6", text: "M6-2" });
      await seedQ({ chapter: "Ch7", text: "M7-1" });
      await seedQ({ chapter: "Ch7", text: "M7-2" });
      await seedQ({ subject: "Science", chapter: "Ch6", text: "S6-1" });
      await seedQ({ subject: "Science", chapter: "Ch6", text: "S6-2" });
    });

    it("chapter Ch6 picks ONLY Ch6 questions of that subject", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "Ch6", mcqCount: 2 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["M6-1", "M6-2"]);
    });

    it("chapter Ch7 picks ONLY Ch7 questions", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "Ch7", mcqCount: 2 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["M7-1", "M7-2"]);
    });

    it("a chapter with NO questions errors (nothing picked for that chapter)", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "Ch9", mcqCount: 1 }),
      );
      expect(status).toBe(400);
      expect(String(data.error)).toContain("بینک میں سوال کم ہیں");
      expect(String(data.error)).toContain("MCQ");
      expect(await db.select().from(papers)).toHaveLength(0);
    });

    it("no chapter given picks from every chapter (v12 behaviour)", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ mcqCount: 2 }),
      );
      expect(status).toBe(201);
      expect(data.totalMarks).toBe(10);
      expect((await pickedTexts(data.paperId as number)).length).toBe(2);
    });

    it("an empty chapter string is the same as no chapter", async () => {
      const { status } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "", mcqCount: 2 }),
      );
      expect(status).toBe(201);
    });

    it("a chapter from ANOTHER subject does not leak in (subject + chapter together)", async () => {
      // Science has Ch6 too, but this paper is Maths — only Maths Ch6 counts.
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "Ch6", mcqCount: 2 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["M6-1", "M6-2"]);
    });
  });

  // ---------------------------------------------------------- class filter
  describe("generate class filter (paper's own classId)", () => {
    beforeEach(async () => {
      await seedQ({ text: "U-1" });
      await seedQ({ text: "U-2" });
      await seedQ({ classId: base.classAId, text: "A-1" });
      await seedQ({ classId: base.classAId, text: "A-2" });
      await seedQ({ classId: base.classBId, text: "B-1" });
      await seedQ({ classId: base.classBId, text: "B-2" });
    });

    it("a Class A paper picks untagged + Class A questions only", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ mcqCount: 4 }),
      );
      expect(status).toBe(201);
      expect(data.totalMarks).toBe(20);
      const picked = await pickedTexts(data.paperId as number);
      expect(picked).toEqual(["A-1", "A-2", "U-1", "U-2"]);
      expect(picked).not.toContain("B-1");
      expect(picked).not.toContain("B-2");
    });

    it("a Class B paper picks untagged + Class B questions only", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ classId: base.classBId, mcqCount: 4 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["B-1", "B-2", "U-1", "U-2"]);
    });

    it("asking for more than the filtered pool errors (no silent outside pick)", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ mcqCount: 5 }),
      );
      expect(status).toBe(400);
      expect(String(data.error)).toContain("بینک میں سوال کم ہیں");
      expect(await db.select().from(papers)).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------- combined
  describe("chapter + class together", () => {
    beforeEach(async () => {
      await seedQ({ chapter: "Ch6", classId: base.classAId, text: "C6A" });
      await seedQ({ chapter: "Ch6", classId: base.classBId, text: "C6B" });
      await seedQ({ chapter: "Ch6", text: "C6U" });
      await seedQ({ chapter: "Ch7", classId: base.classAId, text: "C7A" });
    });

    it("Class A + Ch6 picks Ch6/Class-A + Ch6/untagged only", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "Ch6", mcqCount: 2 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["C6A", "C6U"]);
    });

    it("Class B + Ch6 picks Ch6/Class-B + Ch6/untagged only", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ classId: base.classBId, chapter: "Ch6", mcqCount: 2 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["C6B", "C6U"]);
    });

    it("Class A + Ch7 picks the one Ch7/Class-A question", async () => {
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ chapter: "Ch7", mcqCount: 1 }),
      );
      expect(status).toBe(201);
      expect(await pickedTexts(data.paperId as number)).toEqual(["C7A"]);
    });

    it("Class B + Ch7 errors — the only Ch7 question belongs to Class A", async () => {
      const { status } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ classId: base.classBId, chapter: "Ch7", mcqCount: 1 }),
      );
      expect(status).toBe(400);
    });
  });

  // ---------------------------------------------------------- no-filter baseline
  describe("no filter chosen = v12 behaviour", () => {
    it("untagged, chapter-less questions pick and total exactly as before", async () => {
      await seedQ({ marks: 2, text: "Q-2" });
      await seedQ({ marks: 3, text: "Q-3" });
      await seedQ({ marks: 5, text: "Q-5" });
      const { status, data } = await post(
        generatePaper,
        "http://test/api/papers/generate",
        base.principal,
        genBody({ mcqCount: 3 }),
      );
      expect(status).toBe(201);
      expect(data.totalMarks).toBe(10);
      const [paper] = await db.select().from(papers).where(eq(papers.id, data.paperId as number));
      expect(paper.subject).toBe("Maths");
      expect(paper.classId).toBe(base.classAId);
      expect(paper.totalMarks).toBe(10);
      expect(await pickedTexts(data.paperId as number)).toEqual(["Q-2", "Q-3", "Q-5"]);
    });
  });

  // ---------------------------------------------------------- UI strings + wiring
  describe("v13 UI strings + page wiring", () => {
    it("new dict keys exist in both languages", () => {
      expect(getT("ur")("papers.chapterFilter")).toBe("باب (اختیاری)");
      expect(getT("en")("papers.chapterFilter")).toBe("Chapter (optional)");
      expect(getT("ur")("papers.questionClass")).toBe("کلاس (اختیاری)");
      expect(getT("en")("papers.questionClass")).toBe("Class (optional)");
      expect(getT("ur")("papers.allChapters")).toBe("تمام ابواب");
      expect(getT("en")("papers.allChapters")).toBe("All chapters");
      expect(getT("ur")("papers.allClasses")).toBe("تمام کلاسیں");
      expect(getT("en")("papers.allClasses")).toBe("All classes");
    });

    it("bankItem renders chapter + class parts when given, and nothing dangling when empty", () => {
      const full = getT("ur")("papers.bankItem", {
        subject: "Maths",
        type: "mcq",
        marks: 5,
        chapterPart: " — باب: Ch6",
        classPart: " — Class 5 A",
        text: "Q?",
      });
      expect(full).toContain("باب: Ch6");
      expect(full).toContain("Class 5 A");
      const bare = getT("en")("papers.bankItem", {
        subject: "Maths",
        type: "mcq",
        marks: 5,
        chapterPart: "",
        classPart: "",
        text: "Q?",
      });
      expect(bare).toBe("Maths — mcq — 5 marks — Q?");
      expect(bare).not.toContain("{");
    });

    it("the papers page wires the chapter select, the class tag and the bank display", () => {
      const page = readFileSync(join(process.cwd(), "src/app/(app)/papers/page.tsx"), "utf8");
      expect(page).toContain("papers.chapterFilter");
      expect(page).toContain("papers.allChapters");
      expect(page).toContain("papers.questionClass");
      expect(page).toContain("papers.allClasses");
      expect(page).toContain("chapterPart");
      expect(page).toContain("classPart");
      expect(page).toContain("chapterOptions");
    });

    it("ApiForm supports an emptyLabel for optional selects", () => {
      const form = readFileSync(join(process.cwd(), "src/app/(app)/forms.tsx"), "utf8");
      expect(form).toContain("emptyLabel");
      expect(form).toContain('f.emptyLabel ?? t("common.choose")');
    });
  });
});
