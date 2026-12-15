import type { Question } from "@/types/game";

/* -------------------------------------------------------------------------- */
/*  Validation / normalization (JSON import, AI output)                       */
/* -------------------------------------------------------------------------- */

export function isQuestion(q: unknown): q is Question {
  if (!q || typeof q !== "object") return false;
  const o = q as Record<string, unknown>;
  return (
    typeof o.id === "number" &&
    typeof o.question === "string" &&
    o.question.trim().length > 0 &&
    Array.isArray(o.options) &&
    o.options.length === 4 &&
    o.options.every((x) => typeof x === "string" && x.trim().length > 0) &&
    typeof o.correctIndex === "number" &&
    Number.isInteger(o.correctIndex) &&
    o.correctIndex >= 0 &&
    o.correctIndex <= 3 &&
    typeof o.explanation === "string"
  );
}

/** Re-assigns ids 1..n so every bank is consistent. */
export function renumberQuestions(list: Question[]): Question[] {
  return list.map((q, i) => ({ ...q, id: i + 1 }));
}

const DEFAULT_EXPLANATION = "No explanation provided.";

/**
 * Accepts loosely-shaped data (JSON import or AI output) and returns only valid questions.
 * `correctIndex` may be a number 0-3, or a letter "A"-"D" (also accepted as `answer`).
 */
export function normalizeQuestions(raw: unknown): { questions: Question[]; skipped: number } {
  let items: unknown[] = [];
  if (Array.isArray(raw)) items = raw;
  else if (raw && typeof raw === "object" && Array.isArray((raw as { questions?: unknown }).questions)) {
    items = (raw as { questions: unknown[] }).questions;
  }

  const out: Question[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const it of items) {
    if (!it || typeof it !== "object") {
      skipped++;
      continue;
    }
    const o = it as Record<string, unknown>;
    const question = typeof o.question === "string" ? o.question.trim() : "";
    const options = Array.isArray(o.options) ? o.options.map((x) => (typeof x === "string" ? x.trim() : "")) : [];

    let idx: number = NaN;
    const ci = o.correctIndex ?? o.answer;
    if (typeof ci === "number") idx = ci;
    else if (typeof ci === "string") {
      const letter = ci.trim().toUpperCase();
      if (/^[A-D]$/.test(letter)) idx = letter.charCodeAt(0) - 65;
      else if (/^[0-3]$/.test(letter)) idx = Number(letter);
    }

    const explanation =
      typeof o.explanation === "string" && o.explanation.trim() ? o.explanation.trim() : DEFAULT_EXPLANATION;

    const valid =
      question.length > 0 &&
      options.length === 4 &&
      options.every((x) => x.length > 0) &&
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx <= 3;
    const key = question.toLowerCase();
    if (!valid || seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    out.push({
      id: out.length + 1,
      question,
      options: options as [string, string, string, string],
      correctIndex: idx as 0 | 1 | 2 | 3,
      explanation,
    });
  }
  return { questions: out, skipped };
}

/* -------------------------------------------------------------------------- */
/*  Bulk paste parser                                                         */
/* -------------------------------------------------------------------------- */

export interface ParsedBlock {
  /** 1-based position of the block in the pasted text. */
  index: number;
  /** Original text of the block, for display next to errors. */
  raw: string;
  /** Present only when the block is valid. `id` is a placeholder; call renumberQuestions. */
  question?: Question;
  errors: string[];
}

export interface BulkParseResult {
  blocks: ParsedBlock[];
  questions: Question[]; // valid ones, in order
  invalidCount: number;
}

const RE_NUMBERED = /^\s*(?:no\.?\s*)?(\d+)\s*[.)]\s*(.*)$/i;
const RE_OPTION = /^\s*\(?([A-Da-d])\s*[.)\]:]\s*(.*)$/;
const RE_ANSWER = /^\s*(?:answer|ans|jawaban|jwb|kunci(?:\s+jawaban)?)\s*[:=\-]?\s*\(?\s*([A-Da-d])\s*\)?(?![A-Za-z])/i;
const RE_EXPLANATION = /^\s*(?:explanation|penjelasan|pembahasan|alasan)\s*[:\-]\s*(.*)$/i;

type Field = "question" | "A" | "B" | "C" | "D" | "explanation";

interface Draft {
  lines: string[];
  question: string[];
  options: Record<"A" | "B" | "C" | "D", string[]>;
  optionCount: number;
  answer: string | null;
  answerCount: number;
  explanation: string[];
  field: Field;
}

const newDraft = (): Draft => ({
  lines: [],
  question: [],
  options: { A: [], B: [], C: [], D: [] },
  optionCount: 0,
  answer: null,
  answerCount: 0,
  explanation: [],
  field: "question",
});

/**
 * Parses pasted questions. Supported per question:
 *
 *   1. Question text
 *   A. option   (also  A) option  /  (A) option  /  A: option)
 *   B. ...
 *   C. ...
 *   D. ...
 *   Answer: B        (or  Jawaban: B,  Kunci jawaban: B)
 *   Explanation: ... (optional; also Penjelasan / Pembahasan)
 *
 * Questions are separated by a blank line and/or a new numbered line.
 * Invalid blocks are returned with error messages so the UI can highlight them.
 */
export function parseBulkQuestions(text: string): BulkParseResult {
  const blocks: ParsedBlock[] = [];
  let d = newDraft();

  const hasContent = (x: Draft) => x.lines.length > 0;

  const flush = () => {
    if (!hasContent(d)) {
      d = newDraft();
      return;
    }
    blocks.push(buildBlock(d, blocks.length + 1));
    d = newDraft();
  };

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li].trimEnd();
    if (line.trim() === "") {
      // A blank line ends a block once it is "complete" (has an answer, or all 4 options),
      // unless the next non-blank line is still this block's Answer / Explanation line.
      if (hasContent(d) && (d.answer !== null || d.optionCount >= 4)) {
        let next = "";
        for (let j = li + 1; j < lines.length; j++) {
          if (lines[j].trim() !== "") {
            next = lines[j];
            break;
          }
        }
        const continues = d.answer === null && (RE_ANSWER.test(next) || RE_EXPLANATION.test(next));
        if (!continues) flush();
      }
      continue;
    }

    const ans = RE_ANSWER.exec(line);
    if (ans) {
      d.lines.push(line);
      d.answerCount++;
      if (d.answer === null) d.answer = ans[1].toUpperCase();
      d.field = "explanation";
      // inline explanation after the answer letter, e.g. "Answer: B - because..."
      continue;
    }

    const exp = RE_EXPLANATION.exec(line);
    if (exp) {
      d.lines.push(line);
      d.field = "explanation";
      if (exp[1].trim()) d.explanation.push(exp[1].trim());
      continue;
    }

    const num = RE_NUMBERED.exec(line);
    const opt = RE_OPTION.exec(line);

    // A numbered line starts a new question when the current block already has options/answer.
    if (num && !opt && (d.optionCount > 0 || d.answer !== null)) {
      flush();
    }
    // An option line whose letter was already seen starts a new, question-less block.
    if (opt) {
      const letter = opt[1].toUpperCase() as "A" | "B" | "C" | "D";
      if (d.answer !== null && d.field === "explanation" && d.options[letter].length > 0) flush();
      d.lines.push(line);
      d.options[letter].push(opt[2].trim());
      d.optionCount = (["A", "B", "C", "D"] as const).filter((k) => d.options[k].length > 0).length;
      d.field = letter;
      continue;
    }

    d.lines.push(line);
    if (num && d.question.length === 0 && d.optionCount === 0) {
      d.question.push(num[2].trim());
      d.field = "question";
      continue;
    }
    // continuation of whatever field we are in
    const t = line.trim();
    if (d.field === "explanation") d.explanation.push(t);
    else if (d.field === "question") d.question.push(t);
    else d.options[d.field].push(t);
  }
  flush();

  const questions = blocks.filter((b) => b.question).map((b) => b.question as Question);
  return { blocks, questions, invalidCount: blocks.length - questions.length };
}

function buildBlock(d: Draft, index: number): ParsedBlock {
  const errors: string[] = [];
  const question = d.question.join(" ").trim();
  if (!question) errors.push("Missing the question text.");

  const letters = ["A", "B", "C", "D"] as const;
  const missing = letters.filter((l) => d.options[l].join(" ").trim() === "");
  if (missing.length > 0) errors.push(`Missing option${missing.length > 1 ? "s" : ""} ${missing.join(", ")}.`);

  if (d.answer === null) errors.push('Missing a valid answer line. Add "Answer: B" or "Jawaban: B" (A-D).');
  else if (d.answerCount > 1) errors.push("More than one answer line found. Keep exactly one.");

  const raw = d.lines.join("\n");
  if (errors.length > 0) return { index, raw, errors };

  const correctIndex = (d.answer as string).charCodeAt(0) - 65;
  return {
    index,
    raw,
    errors,
    question: {
      id: index,
      question,
      options: letters.map((l) => d.options[l].join(" ").trim()) as [string, string, string, string],
      correctIndex: correctIndex as 0 | 1 | 2 | 3,
      explanation: d.explanation.join(" ").trim() || DEFAULT_EXPLANATION,
    },
  };
}
