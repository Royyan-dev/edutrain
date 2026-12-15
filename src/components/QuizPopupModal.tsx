"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_ATTEMPTS,
  SCORE,
  applyScoreDelta,
  buildPoliceSequence,
  type Question,
  type ScoreEvent,
} from "@/types/game";

/* -------------------------------------------------------------------------- */
/*  Pure state machine (exported so the rules can be unit-tested)             */
/* -------------------------------------------------------------------------- */

export type QuizMode = "GATE" | "POLICE";
export type QuizPhase = "ASKING" | "CORRECT" | "REVEAL";

export interface QuizFeedback {
  tone: "good" | "bad" | "warn";
  text: string;
  note?: string;
}

export interface QuizState {
  mode: QuizMode;
  /** Gate / question k the player is heading to (0-based). Cleared when the quiz resolves. */
  target: number;
  /** Questions shown in order. GATE: [k]. POLICE: [k, k+1, ..., N-1, k]. */
  sequence: number[];
  step: number;
  phase: QuizPhase;
  /** Wrong options already tried on the CURRENT question. Reset whenever a new question is shown. */
  wrongPicks: number[];
  feedback: QuizFeedback | null;
  /** Question whose answer + explanation is being revealed (always the displayed one). */
  revealIndex: number | null;
}

export type QuizAction = { type: "ANSWER"; option: number } | { type: "PASS" };

export function createQuizState(mode: QuizMode, target: number, total: number): QuizState {
  return {
    mode,
    target,
    sequence: mode === "GATE" ? [target] : buildPoliceSequence(target, total),
    step: 0,
    phase: "ASKING",
    wrongPicks: [],
    feedback: null,
    revealIndex: null,
  };
}

export const currentQuestionIndex = (s: QuizState): number => s.sequence[s.step];

/**
 * The question this quiz actually ended on. In police mode that can be a later question than the
 * target (escalation), and its gate must be removed too so it is never asked a second time.
 */
export const resolvedQuestionIndex = (s: QuizState): number =>
  s.phase === "REVEAL" && s.revealIndex !== null ? s.revealIndex : currentQuestionIndex(s);

/** Police mode, last entry of the sequence: the retry of the original question k. */
export const isFinalPoliceAttempt = (s: QuizState): boolean =>
  s.mode === "POLICE" && s.step === s.sequence.length - 1;

function deltaNote(score: number, delta: number): string | undefined {
  if (delta === 0) return undefined;
  const actual = applyScoreDelta(score, delta) - score;
  const sign = actual > 0 ? "+" : "";
  if (actual !== delta) return `${sign}${actual} pts (score can't go below 0)`;
  return `${sign}${delta} pts`;
}

/**
 * Applies one player action. Returns the next state plus the scoring event (if any).
 * `score` is the score BEFORE the action (used only to word the floor note).
 */
export function resolveQuizAction(
  s: QuizState,
  action: QuizAction,
  questions: Question[],
  score: number,
): { state: QuizState; event: ScoreEvent | null } {
  if (s.phase !== "ASKING") return { state: s, event: null };
  const cur = currentQuestionIndex(s);
  const q = questions[cur];
  if (!q) return { state: s, event: null };

  if (action.type === "PASS") {
    return {
      state: {
        ...s,
        phase: "REVEAL",
        revealIndex: cur,
        feedback: {
          tone: "warn",
          text: "Answer revealed.",
          note: deltaNote(score, SCORE.PASS),
        },
      },
      event: { kind: "pass", delta: SCORE.PASS, questionIndex: cur },
    };
  }

  const option = action.option;
  if (option < 0 || option > 3 || s.wrongPicks.includes(option)) return { state: s, event: null };

  if (option === q.correctIndex) {
    return {
      state: {
        ...s,
        phase: "CORRECT",
        feedback: { tone: "good", text: "Correct!", note: deltaNote(score, SCORE.CORRECT) },
      },
      event: { kind: "correct", delta: SCORE.CORRECT, questionIndex: cur },
    };
  }

  // ---- wrong answer: every question gives MAX_ATTEMPTS chances, no points lost until they run out ----
  const wrongPicks = [...s.wrongPicks, option];
  const left = MAX_ATTEMPTS - wrongPicks.length;

  if (left > 0) {
    return {
      state: {
        ...s,
        wrongPicks,
        feedback: {
          tone: "bad",
          text: `Wrong! ${left} ${left === 1 ? "chance" : "chances"} left. Try again or press Pass`,
        },
      },
      event: { kind: "wrong", delta: 0, questionIndex: cur },
    };
  }

  // out of chances
  if (s.mode === "GATE") {
    return {
      state: {
        ...s,
        wrongPicks,
        phase: "REVEAL",
        revealIndex: cur,
        feedback: {
          tone: "bad",
          text: "Out of chances. Here is the answer.",
          note: deltaNote(score, SCORE.WRONG_AT_GATE),
        },
      },
      event: { kind: "wrong", delta: SCORE.WRONG_AT_GATE, questionIndex: cur },
    };
  }

  // POLICE
  if (!isFinalPoliceAttempt(s)) {
    // Sequential escalation: do NOT reveal anything, jump straight to the next question (fresh chances).
    return {
      state: {
        ...s,
        step: s.step + 1,
        wrongPicks: [],
        feedback: { tone: "bad", text: "Out of chances! The police fire another question at you." },
      },
      event: { kind: "wrong", delta: 0, questionIndex: cur },
    };
  }

  // Failed the retry of question k: -75 and reveal ONLY question k.
  return {
    state: {
      ...s,
      wrongPicks,
      phase: "REVEAL",
      revealIndex: cur, // cur === s.target on the final attempt
      feedback: {
        tone: "bad",
        text: "Failed again. The police let you go, but here is the answer.",
        note: deltaNote(score, SCORE.POLICE_TOTAL_FAILURE),
      },
    },
    event: { kind: "wrong", delta: SCORE.POLICE_TOTAL_FAILURE, questionIndex: cur },
  };
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

interface QuizPopupModalProps {
  mode: QuizMode;
  /** Gate index (GATE) or the gate the player was heading to when busted (POLICE). 0-based. */
  targetIndex: number;
  questions: Question[];
  score: number;
  onScore: (event: ScoreEvent) => void;
  /**
   * Quiz finished: remove physical gate `targetIndex` and resume running.
   * `answeredIndex` is the question the quiz ended on; it differs from `targetIndex` when the police
   * escalated to a later question that was then answered or revealed. That gate must go too.
   */
  onResolve: (targetIndex: number, answeredIndex: number) => void;
}

const LETTERS = ["A", "B", "C", "D"] as const;

export default function QuizPopupModal({
  mode,
  targetIndex,
  questions,
  score,
  onScore,
  onResolve,
}: QuizPopupModalProps) {
  const [state, setState] = useState<QuizState>(() => createQuizState(mode, targetIndex, questions.length));
  const onResolveRef = useRef(onResolve);
  const continueRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    onResolveRef.current = onResolve;
  });

  const act = useCallback(
    (action: QuizAction) => {
      const { state: next, event } = resolveQuizAction(state, action, questions, score);
      if (next === state) return;
      setState(next);
      if (event) onScore(event);
    },
    [state, questions, score, onScore],
  );

  // Correct answer: show green feedback briefly, then open the gate and resume.
  useEffect(() => {
    if (state.phase !== "CORRECT") return;
    const answered = resolvedQuestionIndex(state);
    const id = window.setTimeout(() => onResolveRef.current(state.target, answered), 1100);
    return () => window.clearTimeout(id);
  }, [state]);

  // Reveal: focus the continue button so Enter/Space continues.
  useEffect(() => {
    if (state.phase === "REVEAL") continueRef.current?.focus();
  }, [state.phase]);

  // Keyboard shortcuts: A-D or 1-4 to answer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      const idx = ["a", "b", "c", "d"].indexOf(k) >= 0 ? ["a", "b", "c", "d"].indexOf(k) : ["1", "2", "3", "4"].indexOf(k);
      if (idx >= 0) act({ type: "ANSWER", option: idx });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act]);

  const curIdx = currentQuestionIndex(state);
  const q = questions[curIdx];
  if (!q) return null;

  const police = state.mode === "POLICE";
  const finalAttempt = isFinalPoliceAttempt(state);
  const asking = state.phase === "ASKING";
  const showCorrect = state.phase === "CORRECT" || state.phase === "REVEAL";

  const feedbackStyle =
    state.feedback?.tone === "good"
      ? "bg-emerald-500/20 text-emerald-200 ring-emerald-400"
      : state.feedback?.tone === "bad"
        ? "bg-red-500/20 text-red-200 ring-red-400"
        : "bg-amber-400/20 text-amber-100 ring-amber-300";

  return (
    <div
      className={
        "pointer-events-auto absolute inset-0 z-20 flex items-end justify-center p-3 sm:items-center sm:p-6 " +
        (police ? "bg-[#450a0a]/45" : "bg-black/40")
      }
    >
      <style>{`@keyframes edutrain-siren { 0% { background-position: 0% 0 } 100% { background-position: 200% 0 } }`}</style>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={police ? "Busted by police" : "Question gate"}
        className={
          "flex max-h-[94vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl bg-[#1e1b4b] text-white shadow-2xl ring-4 " +
          (police ? "ring-red-500" : "ring-yellow-300")
        }
      >
        {police && (
          <div className="h-2.5 w-full bg-[linear-gradient(90deg,#ef4444,#3b82f6,#ef4444)] bg-[length:200%_100%] [animation:edutrain-siren_0.9s_linear_infinite]" />
        )}

        {/* header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div>
            {police ? (
              <h2 className="text-xl font-black italic leading-tight text-red-400 sm:text-2xl">
                Busted by Police! Answer to Escape
              </h2>
            ) : (
              <h2 className="text-xl font-black italic leading-tight text-yellow-300 sm:text-2xl">
                QUESTION GATE {state.target + 1} / {questions.length}
              </h2>
            )}
            <p className="mt-0.5 text-xs font-bold tracking-wider text-sky-300">
              {police
                ? `QUESTION ${curIdx + 1} / ${questions.length}${finalAttempt ? " · FINAL ATTEMPT" : ""}`
                : `QUESTION ${curIdx + 1}`}
            </p>
          </div>
          <div className="shrink-0 rounded-2xl bg-black/30 px-3 py-1.5 text-right">
            <div className="text-[10px] font-extrabold tracking-widest text-sky-300">SCORE</div>
            <div className="text-xl font-black leading-none text-yellow-300">{score.toLocaleString()}</div>
          </div>
        </div>

        {/* body */}
        <div className="flex-1 overflow-y-auto px-5 pb-2 pt-3">
          <p className="text-lg font-extrabold leading-snug sm:text-xl">{q.question}</p>

          {asking && (
            <p className="mt-2 flex items-center gap-1.5 text-xs font-black tracking-widest text-sky-300">
              CHANCES
              {Array.from({ length: MAX_ATTEMPTS }, (_, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className={
                    "inline-block h-3 w-3 rounded-full ring-2 " +
                    (i < MAX_ATTEMPTS - state.wrongPicks.length
                      ? "bg-yellow-300 ring-yellow-100"
                      : "bg-transparent ring-white/30")
                  }
                />
              ))}
              <span className="sr-only">{MAX_ATTEMPTS - state.wrongPicks.length} left</span>
            </p>
          )}

          {state.feedback && (
            <div
              role="status"
              aria-live="polite"
              className={"mt-3 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm font-bold ring-2 " + feedbackStyle}
            >
              <span>{state.feedback.text}</span>
              {state.feedback.note && <span className="shrink-0 font-black">{state.feedback.note}</span>}
            </div>
          )}

          <div className="mt-3 grid gap-2">
            {q.options.map((opt, i) => {
              const isCorrect = i === q.correctIndex;
              const isWrongPick = state.wrongPicks.includes(i);
              let cls = "bg-white/10 ring-white/20 hover:bg-white/20";
              if (isWrongPick) cls = "bg-white/5 ring-white/10 text-white/40 line-through";
              else if (showCorrect && isCorrect) cls = "bg-emerald-500/40 ring-emerald-300 text-white";
              else if (showCorrect) cls = "bg-white/5 ring-white/10 opacity-50";
              return (
                <button
                  key={i}
                  type="button"
                  disabled={!asking || isWrongPick}
                  onClick={() => act({ type: "ANSWER", option: i })}
                  className={
                    "flex items-center gap-3 rounded-2xl px-3 py-2.5 text-left font-bold ring-2 transition enabled:active:scale-[0.99] disabled:cursor-default " +
                    cls
                  }
                >
                  <span
                    className={
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm font-black " +
                      (showCorrect && isCorrect ? "bg-emerald-400 text-emerald-950" : "bg-yellow-300 text-[#3b2200]")
                    }
                  >
                    {LETTERS[i]}
                  </span>
                  <span className="flex-1">{opt}</span>
                  {showCorrect && isCorrect && <span aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>

          {state.phase === "REVEAL" && state.revealIndex !== null && (
            <div className="mt-3 rounded-2xl bg-emerald-500/15 p-3 text-sm ring-2 ring-emerald-400/60">
              <p className="font-black text-emerald-300">
                Correct answer: {LETTERS[questions[state.revealIndex].correctIndex]}.{" "}
                {questions[state.revealIndex].options[questions[state.revealIndex].correctIndex]}
              </p>
              <p className="mt-1 text-emerald-50/90">{questions[state.revealIndex].explanation}</p>
            </div>
          )}
        </div>

        {/* footer */}
        <div className="px-5 pb-5 pt-2">
          {asking && (
            <button
              type="button"
              onClick={() => act({ type: "PASS" })}
              className="w-full rounded-2xl bg-amber-400/90 py-3 text-base font-black text-[#3b2200] shadow-[0_4px_0_#b45309] transition active:translate-y-0.5 active:shadow-[0_1px_0_#b45309]"
            >
              Pass / Reveal Answer (-50 pts)
            </button>
          )}
          {state.phase === "REVEAL" && (
            <button
              ref={continueRef}
              type="button"
              onClick={() => onResolve(state.target, resolvedQuestionIndex(state))}
              className="w-full rounded-2xl bg-[linear-gradient(to_bottom,#4ade80,#16a34a)] py-3 text-lg font-black text-white shadow-[0_4px_0_#14532d] transition active:translate-y-0.5 active:shadow-[0_1px_0_#14532d]"
            >
              {police ? "Escape & Continue" : "Continue Run"}
            </button>
          )}
          {state.phase === "CORRECT" && (
            <p className="py-3 text-center text-sm font-bold text-emerald-300">
              {police ? "Escaping..." : "Opening the gate..."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
