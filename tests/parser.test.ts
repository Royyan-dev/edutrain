// Tests for the bulk paste parser and the JSON/AI normalizer. Run with: npm run test:logic
import { normalizeQuestions, parseBulkQuestions } from "@/lib/bulkQuestionParser";

let passed = 0;
let failed = 0;
const eq = (name: string, got: unknown, expected: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n   got      ${JSON.stringify(got)}\n   expected ${JSON.stringify(expected)}`}`);
};

// --- "Answer:" format, numbered, blank-line separated
let r = parseBulkQuestions(`1. What is 2+2?
A. 3
B. 4
C. 5
D. 6
Answer: B
Explanation: Basic arithmetic.

2. Capital of France?
A) Berlin
B) Paris
C) Rome
D) Madrid
Answer: B`);
eq("answer format: 2 valid blocks", [r.questions.length, r.invalidCount], [2, 0]);
eq("answer format: fields", [r.questions[0].question, r.questions[0].correctIndex, r.questions[0].explanation], ["What is 2+2?", 1, "Basic arithmetic."]);
eq("A) style options", r.questions[1].options, ["Berlin", "Paris", "Rome", "Madrid"]);
eq("missing explanation gets a default", r.questions[1].explanation, "No explanation provided.");

// --- "Jawaban:" format (Indonesian), lowercase letter, no numbering
r = parseBulkQuestions(`Apa warna langit saat cerah?
a. Hijau
b. Merah
c. Biru
d. Hitam
Jawaban: c
Penjelasan: Hamburan Rayleigh.`);
eq("Jawaban format", [r.questions.length, r.questions[0]?.correctIndex, r.questions[0]?.explanation], [1, 2, "Hamburan Rayleigh."]);

r = parseBulkQuestions(`1. Soal satu?
A. a
B. b
C. c
D. d
Kunci jawaban: D
2. Soal dua?
A. a
B. b
C. c
D. d
JAWABAN : A`);
eq("no blank line between numbered questions", [r.questions.length, r.questions.map((q) => q.correctIndex)], [2, [3, 0]]);

// --- answer after a blank line
r = parseBulkQuestions(`1. Q?
A. a
B. b
C. c
D. d

Answer: A`);
eq("blank line before Answer still one block", [r.blocks.length, r.questions.length], [1, 1]);

// --- invalid blocks are flagged
r = parseBulkQuestions(`1. Good one?
A. a
B. b
C. c
D. d
Answer: A

2. No answer marker here
A. a
B. b
C. c
D. d

3. Bad answer letter
A. a
B. b
C. c
D. d
Answer: E`);
eq("invalid blocks flagged", [r.blocks.length, r.questions.length, r.invalidCount], [3, 1, 2]);
eq("block 2 error mentions the answer line", /answer/i.test(r.blocks[1].errors.join(" ")), true);
eq("block 3 (answer E) is invalid", r.blocks[2].question === undefined, true);

r = parseBulkQuestions(`1. Only three options?
A. a
B. b
C. c
Answer: A`);
eq("missing option D flagged", [r.invalidCount, /D/.test(r.blocks[0].errors.join(" "))], [1, true]);

r = parseBulkQuestions("");
eq("empty input", [r.blocks.length, r.questions.length], [0, 0]);

r = parseBulkQuestions(`1. Multi-line
question text here?
A. first
   continued
B. b
C. c
D. d
Answer: A`);
eq("multi-line question + option", [r.questions[0]?.question, r.questions[0]?.options[0]], ["Multi-line question text here?", "first continued"]);

// --- normalizeQuestions (JSON import / AI output)
let n = normalizeQuestions([
  { question: "Q1", options: ["a", "b", "c", "d"], correctIndex: 2, explanation: "e" },
  { question: "Q2", options: ["a", "b", "c", "d"], answer: "D" },
  { question: "q1", options: ["a", "b", "c", "d"], correctIndex: 0, explanation: "dup" },
  { question: "Q3", options: ["a", "b", "c"], correctIndex: 0, explanation: "three options" },
  { question: "Q4", options: ["a", "b", "c", "d"], correctIndex: 4, explanation: "bad index" },
  { question: "", options: ["a", "b", "c", "d"], correctIndex: 0, explanation: "" },
  null,
]);
eq("normalize keeps only valid, de-duplicated", [n.questions.length, n.skipped], [2, 5]);
eq("normalize ids are 1..n and letter answers work", [n.questions.map((q) => q.id), n.questions[1].correctIndex], [[1, 2], 3]);
n = normalizeQuestions({ version: 1, questions: [{ question: "Q", options: ["1", "2", "3", "4"], correctIndex: 0, explanation: "x" }] });
eq("normalize accepts the export wrapper", n.questions.length, 1);
eq("normalize rejects garbage", normalizeQuestions("nope").questions.length, 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
