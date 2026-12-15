// Standardized data contracts for Edutrain (PRD Section 6.B).

/** Multiple-choice question. Every question source MUST normalize to this shape. */
export interface Question {
  id: number;
  question: string;
  options: [string, string, string, string]; // index 0=A, 1=B, 2=C, 3=D
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
}

/** Character configuration. Persisted in localStorage under "edutrain_character". */
export interface CharacterConfig {
  gender: "male" | "female";
  skinColor: string; // hex
  hairStyle: "short" | "spiky" | "ponytail" | "bob";
  hairColor: string; // hex
  topColor: string; // hex
  bottomColor: string; // hex
  shoeColor: string; // hex
  accessory: "none" | "cap" | "headset";
}

export type GameState =
  | "HOME"
  | "PLAYING"
  | "PAUSED"
  | "PAUSED_QUIZ"
  | "PAUSED_POLICE"
  | "FINISH";

// ---- Shared constants (kept here because the PRD folder structure is fixed) ----

export const DEFAULT_CHARACTER: CharacterConfig = {
  gender: "male",
  skinColor: "#e0ac69",
  hairStyle: "short",
  hairColor: "#2b1b12",
  topColor: "#ef4444",
  bottomColor: "#2563eb",
  shoeColor: "#f8fafc",
  accessory: "cap",
};

export const STORAGE_KEYS = {
  character: "edutrain_character", // localStorage
  highScore: "edutrain_high_score", // localStorage
  muted: "edutrain_muted", // localStorage
  questionBank: "edutrain_question_bank", // sessionStorage
  apiKey: "edutrain_gemini_key", // sessionStorage ONLY (BYOK)
  lastSession: "edutrain_last_session", // localStorage
} as const;

export const MIN_QUESTIONS_TO_PLAY = 3;

// ---- Scoring & quiz rules (PRD Section 6.D) ----
// Pure helpers live here because the PRD's folder structure is fixed and both
// QuizPopupModal, FinishModal and page.tsx share them.

/** Every question gives the player this many chances before it counts as failed. */
export const MAX_ATTEMPTS = 3;

export const SCORE = {
  CORRECT: 100, // standard gate AND police quiz
  WRONG_AT_GATE: -30, // applied ONCE, only when all MAX_ATTEMPTS chances at a gate are used up
  PASS: -50,
  POLICE_TOTAL_FAILURE: -75,
  COIN: 10, // Step 3 (low priority)
} as const;

/** Score starts at 0 and can never go below 0. */
export function applyScoreDelta(score: number, delta: number): number {
  return Math.max(0, score + delta);
}

/** One scoring event. `questionIndex` is 0-based; coins are not tied to a question. */
export type ScoreEvent =
  | { kind: "correct"; delta: 100; questionIndex: number }
  | { kind: "wrong"; delta: 0 | -30 | -75; questionIndex: number }
  | { kind: "pass"; delta: -50; questionIndex: number }
  | { kind: "coin"; delta: 10 };

export type QuestionOutcome = "correct" | "passed" | "missed";

export interface RunStats {
  score: number;
  correct: number; // correct answers (+100 events)
  wrong: number; // wrong answers submitted (every wrong click, incl. police escalation)
  pass: number; // Pass button presses
  coins: number; // gold coins collected (+10 each)
  outcomes: Record<number, QuestionOutcome>; // by 0-based question index
}

export function createRunStats(): RunStats {
  return { score: 0, correct: 0, wrong: 0, pass: 0, coins: 0, outcomes: {} };
}

export function applyScoreEvent(run: RunStats, ev: ScoreEvent): RunStats {
  const next: RunStats = {
    ...run,
    score: applyScoreDelta(run.score, ev.delta),
    outcomes: { ...run.outcomes },
  };
  if (ev.kind === "coin") {
    next.coins += 1;
  } else if (ev.kind === "correct") {
    next.correct += 1;
    next.outcomes[ev.questionIndex] = "correct";
  } else if (ev.kind === "pass") {
    next.pass += 1;
    next.outcomes[ev.questionIndex] = "passed";
  } else {
    next.wrong += 1;
    if (ev.delta < 0) next.outcomes[ev.questionIndex] = "missed"; // out of chances, answer revealed
  }
  return next;
}

/**
 * Police escalation order for target question k (0-based) out of N:
 * k, k+1, ..., N-1, then back to k for the retry. Length is always >= 2.
 */
export function buildPoliceSequence(k: number, total: number): number[] {
  const seq: number[] = [];
  for (let i = k; i < total; i++) seq.push(i);
  seq.push(k);
  return seq;
}

/** Summary of the most recent run, stored in localStorage ("edutrain_last_session"). */
export interface SessionSummary {
  endedAt: string; // ISO date
  result: "finished" | "quit";
  score: number;
  correct: number;
  wrong: number;
  pass: number;
  coins: number;
  accuracy: number; // 0-100
  totalQuestions: number;
  distance: number; // meters
  newHighScore: boolean;
}
