import { parseYaml } from "@/lib/parse-yaml";

/**
 * Lesson self-tests: several questions, one "Check answers" button, a score and per-question feedback.
 * Authored as a ```selftest fenced YAML block (see docs/mdx-authoring.md); validated on the server so
 * an author sees a clear error instead of a broken widget. Nothing is saved: state resets on reload.
 */

export type SelfTestQuestion =
  | { type: "single"; question: string; choices: string[]; answer: number; explanation?: string }
  | { type: "multi"; question: string; choices: string[]; answer: number[]; explanation?: string }
  | { type: "truefalse"; question: string; answer: boolean; explanation?: string }
  | { type: "number"; question: string; answer: number; tolerance: number; unit?: string; explanation?: string };

export type SelfTest = { title?: string; questions: SelfTestQuestion[] };

/** What the learner entered: a choice index, several indexes, true/false, or the typed text. */
export type SelfTestResponse = number | number[] | boolean | string | null;

const MAX_QUESTIONS = 50;
const MAX_CHOICES = 10;
const MAX_TEXT = 2000;

const TYPES = ["single", "multi", "truefalse", "number"] as const;

function text(raw: unknown, where: string, required: boolean): string | undefined {
  if (raw === undefined || raw === null) {
    if (required) throw new Error(`${where} is required`);
    return undefined;
  }
  if (typeof raw !== "string" && typeof raw !== "number") throw new Error(`${where} must be text`);
  const s = String(raw).trim();
  if (required && !s) throw new Error(`${where} must not be empty`);
  if (s.length > MAX_TEXT) throw new Error(`${where} is longer than ${MAX_TEXT} characters`);
  return s || undefined;
}

/** A choice given by its exact text (case and surrounding spaces ignored). */
function choiceIndex(choices: string[], raw: unknown, where: string): number {
  const wanted = text(raw, where, true)!.toLowerCase();
  const i = choices.findIndex((c) => c.toLowerCase() === wanted);
  if (i < 0) throw new Error(`${where} ${JSON.stringify(String(raw))} is not one of the choices`);
  return i;
}

function parseQuestion(raw: unknown, n: number): SelfTestQuestion {
  const where = `question ${n}`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${where} must be a mapping`);
  const q = raw as Record<string, unknown>;
  const question = text(q.question, `${where}: question`, true)!;
  const explanation = text(q.explanation, `${where}: explanation`, false);
  const hasChoices = q.choices !== undefined;

  let type = q.type;
  if (type === undefined) {
    // Inferred from the answer, so most questions need no `type:` line.
    if (typeof q.answer === "boolean") type = "truefalse";
    else if (Array.isArray(q.answer)) type = "multi";
    else if (hasChoices) type = "single";
    else if (typeof q.answer === "number") type = "number";
  }
  if (typeof type !== "string" || !(TYPES as readonly string[]).includes(type)) {
    throw new Error(`${where}: type must be one of ${TYPES.join(", ")} (or leave it out and give choices or an answer)`);
  }

  if (type === "truefalse") {
    if (typeof q.answer !== "boolean") throw new Error(`${where}: answer must be true or false`);
    return { type, question, answer: q.answer, ...(explanation ? { explanation } : {}) };
  }

  if (type === "number") {
    const answer = typeof q.answer === "number" ? q.answer : Number.NaN;
    if (!Number.isFinite(answer)) throw new Error(`${where}: answer must be a number`);
    const tolerance = q.tolerance === undefined ? 0 : q.tolerance;
    if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance < 0) {
      throw new Error(`${where}: tolerance must be a number of 0 or more`);
    }
    const unit = text(q.unit, `${where}: unit`, false);
    return { type, question, answer, tolerance, ...(unit ? { unit } : {}), ...(explanation ? { explanation } : {}) };
  }

  if (!Array.isArray(q.choices) || q.choices.length < 2) throw new Error(`${where}: choices must list at least 2 options`);
  if (q.choices.length > MAX_CHOICES) throw new Error(`${where}: at most ${MAX_CHOICES} choices`);
  const choices = q.choices.map((c, i) => text(c, `${where}: choice ${i + 1}`, true)!);
  if (new Set(choices.map((c) => c.toLowerCase())).size !== choices.length) throw new Error(`${where}: choices must be different`);

  if (type === "single") {
    if (Array.isArray(q.answer)) throw new Error(`${where}: one answer expected (use a list only for several correct choices)`);
    return { type, question, choices, answer: choiceIndex(choices, q.answer, `${where}: answer`), ...(explanation ? { explanation } : {}) };
  }

  const answers = Array.isArray(q.answer) ? q.answer : [q.answer];
  if (answers.length === 0) throw new Error(`${where}: answer must list at least one choice`);
  const answer = [...new Set(answers.map((a) => choiceIndex(choices, a, `${where}: answer`)))].sort((a, b) => a - b);
  return { type: "multi", question, choices, answer, ...(explanation ? { explanation } : {}) };
}

/** Parses and validates a ```selftest block. Throws an Error whose message is meant for the author. */
export function parseSelfTest(source: string): SelfTest {
  let raw: unknown;
  try {
    raw = parseYaml(source);
  } catch (e) {
    throw new Error(`not valid YAML: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  // A bare list of questions is fine too.
  const root = Array.isArray(raw) ? { questions: raw } : raw;
  if (root === null || typeof root !== "object") throw new Error("expected `questions:` with a list of questions");
  const o = root as Record<string, unknown>;
  if (!Array.isArray(o.questions) || o.questions.length === 0) throw new Error("`questions:` must list at least one question");
  if (o.questions.length > MAX_QUESTIONS) throw new Error(`at most ${MAX_QUESTIONS} questions`);
  const title = text(o.title, "title", false);
  return { ...(title ? { title } : {}), questions: o.questions.map((q, i) => parseQuestion(q, i + 1)) };
}

/** "1,210.50", "$1 210", "8%" → number; anything else → null. */
export function parseNumberAnswer(input: string): number | null {
  const cleaned = input.trim().replace(/[\s,$€£%]/g, "");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function isAnswered(q: SelfTestQuestion, r: SelfTestResponse): boolean {
  if (r === null || r === undefined) return false;
  if (q.type === "multi") return Array.isArray(r) && r.length > 0;
  if (q.type === "number") return typeof r === "string" && r.trim() !== "";
  return true;
}

export function isCorrect(q: SelfTestQuestion, r: SelfTestResponse): boolean {
  switch (q.type) {
    case "single":
      return r === q.answer;
    case "truefalse":
      return r === q.answer;
    case "multi": {
      if (!Array.isArray(r)) return false;
      const picked = [...new Set(r)].sort((a, b) => a - b);
      return picked.length === q.answer.length && picked.every((v, i) => v === q.answer[i]);
    }
    case "number": {
      const n = typeof r === "string" ? parseNumberAnswer(r) : null;
      if (n === null) return false;
      // Only floating-point rounding slack (a few ulps of the larger value), so "0.1 + 0.2" matches 0.3
      // with tolerance 0 but a real difference never counts, however large or small the numbers are.
      const rounding = 4 * Number.EPSILON * Math.max(Math.abs(n), Math.abs(q.answer));
      return Math.abs(n - q.answer) <= q.tolerance + rounding;
    }
  }
}

export function score(test: SelfTest, responses: readonly SelfTestResponse[]): number {
  return test.questions.reduce((sum, q, i) => sum + (isCorrect(q, responses[i] ?? null) ? 1 : 0), 0);
}

/** Shape check for already-validated data (what the remark plugin emits); false for anything else. */
export function isSelfTestData(raw: unknown): raw is SelfTest {
  if (raw === null || typeof raw !== "object") return false;
  const t = raw as Record<string, unknown>;
  if (t.title !== undefined && typeof t.title !== "string") return false;
  if (!Array.isArray(t.questions) || t.questions.length === 0 || t.questions.length > MAX_QUESTIONS) return false;
  return t.questions.every((q: unknown) => {
    if (q === null || typeof q !== "object") return false;
    const o = q as Record<string, unknown>;
    if (typeof o.question !== "string" || (o.explanation !== undefined && typeof o.explanation !== "string")) return false;
    const choices = o.choices;
    const okChoices = Array.isArray(choices) && choices.length >= 2 && choices.every((c) => typeof c === "string");
    const inRange = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < (choices as unknown[]).length;
    switch (o.type) {
      case "single":
        return okChoices && inRange(o.answer);
      case "multi":
        return okChoices && Array.isArray(o.answer) && o.answer.length > 0 && o.answer.every(inRange);
      case "truefalse":
        return typeof o.answer === "boolean";
      case "number":
        return typeof o.answer === "number" && typeof o.tolerance === "number" && (o.unit === undefined || typeof o.unit === "string");
      default:
        return false;
    }
  });
}
