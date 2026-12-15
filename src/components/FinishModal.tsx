"use client";

import type { Question, QuestionOutcome, RunStats } from "@/types/game";

interface FinishModalProps {
  questions: Question[];
  stats: RunStats;
  isNewHighScore: boolean;
  onPlayAgain: () => void;
  onBackToHome: () => void;
}

const LETTERS = ["A", "B", "C", "D"] as const;

const OUTCOME_BADGE: Record<QuestionOutcome, { label: string; cls: string }> = {
  correct: { label: "Answered", cls: "bg-emerald-500/25 text-emerald-200 ring-emerald-400/60" },
  passed: { label: "Passed", cls: "bg-amber-400/25 text-amber-100 ring-amber-300/60" },
  missed: { label: "Missed", cls: "bg-red-500/25 text-red-200 ring-red-400/60" },
};

export default function FinishModal({
  questions,
  stats,
  isNewHighScore,
  onPlayAgain,
  onBackToHome,
}: FinishModalProps) {
  const attempts = stats.correct + stats.wrong + stats.pass;
  const accuracy = attempts > 0 ? Math.round((stats.correct / attempts) * 100) : 0;

  return (
    <div className="pointer-events-auto absolute inset-0 z-20 flex items-center justify-center bg-black/45 p-3 [animation:edutrain-fade_0.5s_ease_1.3s_both] sm:p-6">
      <style>{`
        @keyframes edutrain-fade { from { opacity: 0; transform: translateY(16px) } to { opacity: 1; transform: none } }
        @keyframes edutrain-pop { 0%,100% { transform: rotate(-3deg) scale(1) } 50% { transform: rotate(3deg) scale(1.08) } }
      `}</style>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Run summary"
        className="flex max-h-[94vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-[#1e1b4b] text-white shadow-2xl ring-4 ring-yellow-300"
      >
        {/* header */}
        <div className="px-5 pb-3 pt-5 text-center">
          <p className="text-sm font-black tracking-[0.3em] text-sky-300">FINISH LINE!</p>
          <p className="mt-1 text-6xl font-black italic leading-none text-yellow-300 sm:text-7xl">
            {stats.score.toLocaleString()}
          </p>
          <p className="mt-1 text-xs font-extrabold tracking-widest text-sky-200">FINAL SCORE</p>
          {isNewHighScore && (
            <p className="mx-auto mt-3 inline-block rounded-full bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] px-4 py-1 text-sm font-black text-[#3b2200] shadow-[0_3px_0_#b45309] [animation:edutrain-pop_1.2s_ease-in-out_infinite]">
              ★ NEW HIGH SCORE!
            </p>
          )}
        </div>

        {/* stats */}
        <div className="grid grid-cols-4 gap-2 px-5">
          <Stat label="CORRECT" value={String(stats.correct)} tone="text-emerald-300" />
          <Stat label="WRONG" value={String(stats.wrong)} tone="text-red-300" />
          <Stat label="PASS" value={String(stats.pass)} tone="text-amber-300" />
          <Stat label="ACCURACY" value={`${accuracy}%`} tone="text-sky-300" />
        </div>
        <p className="px-5 pt-1 text-center text-[11px] text-sky-200/70">
          Accuracy = correct answers ÷ all attempts (correct + wrong + pass).
          {stats.coins > 0 && ` Coins collected: ${stats.coins} (+${stats.coins * 10} pts).`}
        </p>

        {/* review */}
        <h3 className="px-5 pb-1 pt-3 text-xs font-black tracking-widest text-sky-300">
          REVIEW · {questions.length} QUESTIONS
        </h3>
        <ol className="flex-1 space-y-2 overflow-y-auto px-5 pb-3">
          {questions.map((q, i) => {
            const outcome = stats.outcomes[i];
            return (
              <li key={`${q.id}-${i}`} className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/15">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-extrabold leading-snug">
                    <span className="mr-1 text-yellow-300">{i + 1}.</span>
                    {q.question}
                  </p>
                  {outcome && (
                    <span
                      className={
                        "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-black tracking-wide ring-1 " +
                        OUTCOME_BADGE[outcome].cls
                      }
                    >
                      {OUTCOME_BADGE[outcome].label}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-sm font-bold text-emerald-300">
                  Correct answer: {LETTERS[q.correctIndex]}. {q.options[q.correctIndex]}
                </p>
                <p className="mt-0.5 text-sm text-white/80">{q.explanation}</p>
              </li>
            );
          })}
        </ol>

        {/* actions */}
        <div className="grid grid-cols-2 gap-3 px-5 pb-5 pt-2">
          <button
            type="button"
            onClick={onPlayAgain}
            className="rounded-2xl bg-[linear-gradient(to_bottom,#4ade80,#16a34a)] py-3 text-lg font-black shadow-[0_4px_0_#14532d] transition active:translate-y-0.5 active:shadow-[0_1px_0_#14532d]"
          >
            PLAY AGAIN
          </button>
          <button
            type="button"
            onClick={onBackToHome}
            className="rounded-2xl bg-white/15 py-3 text-lg font-black ring-2 ring-white/30 transition hover:bg-white/25 active:translate-y-0.5"
          >
            BACK TO HOME
          </button>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className="rounded-2xl bg-black/30 px-2 py-2 text-center">
      <div className={"text-2xl font-black leading-none " + tone}>{value}</div>
      <div className="mt-1 text-[10px] font-extrabold tracking-wider text-white/70">{label}</div>
    </div>
  );
}
