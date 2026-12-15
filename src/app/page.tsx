"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import GameCanvas, { type GameCanvasHandle, type ProgressInfo } from "@/components/GameCanvas";
import QuizPopupModal, { type QuizMode } from "@/components/QuizPopupModal";
import FinishModal from "@/components/FinishModal";
import CharacterCustomizer from "@/components/CharacterCustomizer";
import QuestionBankModal from "@/components/QuestionBankModal";
import { isQuestion } from "@/lib/bulkQuestionParser";
import { DEFAULT_QUESTIONS } from "@/lib/defaultQuestions";
import { sound } from "@/lib/soundEffects";
import {
  DEFAULT_CHARACTER,
  MIN_QUESTIONS_TO_PLAY,
  STORAGE_KEYS,
  applyScoreEvent,
  createRunStats,
  type CharacterConfig,
  type GameState,
  type Question,
  type RunStats,
  type ScoreEvent,
  type SessionSummary,
} from "@/types/game";

/* ------------------------------ storage helpers ------------------------------ */

function loadPersisted() {
  let character: CharacterConfig = DEFAULT_CHARACTER;
  let questions: Question[] = DEFAULT_QUESTIONS;
  let highScore = 0;
  let muted = false;
  let lastSession: SessionSummary | null = null;
  try {
    const c = localStorage.getItem(STORAGE_KEYS.character);
    if (c) character = { ...DEFAULT_CHARACTER, ...(JSON.parse(c) as Partial<CharacterConfig>) };
    const hs = parseInt(localStorage.getItem(STORAGE_KEYS.highScore) ?? "0", 10);
    if (Number.isFinite(hs) && hs > 0) highScore = hs;
    muted = localStorage.getItem(STORAGE_KEYS.muted) === "1";
    const ls = localStorage.getItem(STORAGE_KEYS.lastSession);
    if (ls) {
      const parsedSession = JSON.parse(ls) as Partial<SessionSummary>;
      if (parsedSession && typeof parsedSession.score === "number" && typeof parsedSession.endedAt === "string") {
        lastSession = parsedSession as SessionSummary;
      }
    }
    const q = sessionStorage.getItem(STORAGE_KEYS.questionBank);
    if (q) {
      const parsed: unknown = JSON.parse(q);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isQuestion)) questions = parsed;
    }
  } catch {
    // storage unavailable or corrupted: fall back to defaults
  }
  return { character, questions, highScore, muted, lastSession };
}

/* ----------------------------------- icons ----------------------------------- */

type IconProps = { className?: string };
const svgProps = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

const SpeakerOn = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <path d="M3 9v6h4l5 4V5L7 9H3z" />
    <path d="M16 8.5a5 5 0 010 7M19 5.5a9 9 0 010 13" />
  </svg>
);
const SpeakerOff = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <path d="M3 9v6h4l5 4V5L7 9H3z" />
    <path d="M16 9l5 6M21 9l-5 6" />
  </svg>
);
const HelpIcon = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2M12 17h.01" />
  </svg>
);
const PauseIcon = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <path d="M9 5v14M15 5v14" strokeWidth={3.2} />
  </svg>
);
const TrophyIcon = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <path d="M8 4h8v5a4 4 0 01-8 0V4zM8 6H4v1a4 4 0 004 4M16 6h4v1a4 4 0 01-4 4M12 13v4M8 20h8M10 17h4" />
  </svg>
);
const BankIcon = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <rect x="4" y="3" width="16" height="18" rx="3" />
    <path d="M9.5 9a2.5 2.5 0 114 1.8c-.8.5-1.5.9-1.5 1.7M12 16h.01" />
  </svg>
);
const CharacterIcon = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 21c.6-4 3.5-6 7.5-6s6.9 2 7.5 6" />
  </svg>
);
const HistoryIcon = ({ className }: IconProps) => (
  <svg {...svgProps} className={className}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3.5 2" />
  </svg>
);

/* --------------------------------- UI pieces --------------------------------- */

function RoundIconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="pointer-events-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1e1b4b]/85 text-yellow-300 shadow-[0_4px_0_#0f0d2e] ring-2 ring-white/30 backdrop-blur transition active:translate-y-0.5 active:shadow-[0_1px_0_#0f0d2e] sm:h-14 sm:w-14"
    >
      {children}
    </button>
  );
}

function Pill({ children, accent }: { children: React.ReactNode; accent?: boolean }) {
  return (
    <div
      className={
        "pointer-events-auto flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-extrabold tracking-wide shadow-[0_3px_0_rgba(0,0,0,0.35)] ring-2 ring-white/30 sm:text-base " +
        (accent ? "bg-emerald-500 text-white" : "bg-[#1e1b4b]/85 text-white backdrop-blur")
      }
    >
      {children}
    </div>
  );
}

function NavButton({
  label,
  onClick,
  icon,
  center,
}: {
  label: string;
  onClick: () => void;
  icon: React.ReactNode;
  center?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "pointer-events-auto flex flex-col items-center justify-center gap-1 rounded-2xl px-2 py-2 text-[11px] font-black tracking-wider transition active:translate-y-0.5 sm:text-sm " +
        (center
          ? "bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] text-[#3b2200] shadow-[0_4px_0_#b45309]"
          : "bg-white/10 text-white ring-1 ring-white/20 hover:bg-white/20")
      }
    >
      <span className="h-6 w-6 sm:h-7 sm:w-7">{icon}</span>
      {label}
    </button>
  );
}

function GuideModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="pointer-events-auto absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Guide"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#1e1b4b] p-6 text-white shadow-2xl ring-4 ring-yellow-300"
      >
        <h2 className="mb-4 text-2xl font-black italic text-yellow-300">QUICK GUIDE</h2>
        <h3 className="mb-1 text-sm font-black tracking-widest text-sky-300">CONTROLS</h3>
        <ul className="mb-4 space-y-1 text-sm">
          <li><b>← / A</b> and <b>→ / D</b>: switch lane</li>
          <li><b>↑ / W / Space</b>: jump (clears low cargo wagons)</li>
          <li><b>↓ / S</b>: roll / duck (also fast-falls in mid-air)</li>
          <li><b>Touch</b>: swipe left / right / up / down. <b>Esc / P</b> or the top-right button pauses.</li>
        </ul>
        <h3 className="mb-1 text-sm font-black tracking-widest text-sky-300">THE RUN</h3>
        <ul className="mb-4 space-y-1 text-sm">
          <li>Dodge trains. Red-orange ones are moving.</li>
          <li>A Question Gate blocks the whole track every 180 m.</li>
          <li>After the last gate, 180 m later is the Finish Line.</li>
          <li>Gold coins give <b>+10</b>. A blue Shield absorbs one train crash. The run speeds up every 3 gates.</li>
        </ul>
        <h3 className="mb-1 text-sm font-black tracking-widest text-sky-300">SCORING</h3>
        <ul className="mb-4 space-y-1 text-sm">
          <li>Correct answer: <b>+100</b>. Every question gives you <b>3 chances</b>: no penalty if you get it right within them.</li>
          <li>Miss all 3 at a gate: <b>-30</b> and the answer is shown. Pass: <b>-50</b>.</li>
          <li>Hit a train and the police quiz you. 3 misses move you to the next question. Fail the final retry: <b>-75</b>.</li>
          <li>Your score never drops below 0.</li>
        </ul>
        <button
          type="button"
          onClick={onClose}
          className="w-full rounded-2xl bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] py-3 text-lg font-black text-[#3b2200] shadow-[0_4px_0_#b45309] active:translate-y-0.5"
        >
          GOT IT
        </button>
      </div>
    </div>
  );
}

function HistoryModal({ session, onClose }: { session: SessionSummary | null; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const row = (label: string, value: string, tone = "text-white") => (
    <div className="flex items-center justify-between rounded-xl bg-white/5 px-3 py-2">
      <span className="text-xs font-extrabold tracking-wider text-sky-300">{label}</span>
      <span className={"text-base font-black " + tone}>{value}</span>
    </div>
  );

  return (
    <div className="pointer-events-auto absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Last session history"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#1e1b4b] p-5 text-white shadow-2xl ring-4 ring-yellow-300"
      >
        <h2 className="text-2xl font-black italic text-yellow-300">LAST SESSION</h2>
        {session ? (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-white/60">
              {new Date(session.endedAt).toLocaleString()} ·{" "}
              {session.result === "finished" ? "Reached the finish line" : "Left before the finish"}
              {session.newHighScore ? " · New high score!" : ""}
            </p>
            {row("SCORE", session.score.toLocaleString(), "text-yellow-300")}
            {row("CORRECT", String(session.correct), "text-emerald-300")}
            {row("WRONG", String(session.wrong), "text-red-300")}
            {row("PASS", String(session.pass), "text-amber-300")}
            {row("ACCURACY", `${session.accuracy}%`, "text-sky-300")}
            {row("COINS", String(session.coins))}
            {row("QUESTIONS", String(session.totalQuestions))}
            {row("DISTANCE", `${Math.round(session.distance)} m`)}
          </div>
        ) : (
          <p className="mt-3 rounded-2xl bg-white/5 p-4 text-sm text-white/80">
            No runs yet. Play a session and your last result will show up here.
          </p>
        )}
        <button
          type="button"
          onClick={onClose}
          className="mt-4 w-full rounded-2xl bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] py-3 text-lg font-black text-[#3b2200] shadow-[0_4px_0_#b45309] active:translate-y-0.5"
        >
          CLOSE
        </button>
      </div>
    </div>
  );
}

function PauseMenu({
  muted,
  onToggleMute,
  onResume,
  onQuit,
}: {
  muted: boolean;
  onToggleMute: () => void;
  onResume: () => void;
  onQuit: () => void;
}) {
  return (
    <div className="pointer-events-auto absolute inset-0 z-20 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Paused"
        className="w-full max-w-xs rounded-3xl bg-[#1e1b4b] p-5 text-center text-white shadow-2xl ring-4 ring-yellow-300"
      >
        <h2 className="text-3xl font-black italic text-yellow-300">PAUSED</h2>
        <div className="mt-4 space-y-3">
          <button
            type="button"
            autoFocus
            onClick={onResume}
            className="w-full rounded-2xl bg-[linear-gradient(to_bottom,#4ade80,#16a34a)] py-3 text-xl font-black shadow-[0_4px_0_#14532d] active:translate-y-0.5"
          >
            RESUME
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            className="w-full rounded-2xl bg-white/15 py-2.5 text-base font-black ring-2 ring-white/30 hover:bg-white/25"
          >
            {muted ? "SOUND: OFF" : "SOUND: ON"}
          </button>
          <button
            type="button"
            onClick={onQuit}
            className="w-full rounded-2xl bg-red-500/80 py-2.5 text-base font-black shadow-[0_3px_0_#7f1d1d] active:translate-y-0.5"
          >
            QUIT TO HOME
          </button>
        </div>
        <p className="mt-3 text-xs text-white/60">Tip: press Esc or P to pause / resume.</p>
      </div>
    </div>
  );
}

/* ------------------------------------ page ----------------------------------- */

export default function Home() {
  const canvasRef = useRef<GameCanvasHandle>(null);
  const timers = useRef<number[]>([]);

  const [gameState, setGameState] = useState<GameState>("HOME");
  const [character, setCharacter] = useState<CharacterConfig>(DEFAULT_CHARACTER);
  const [questions, setQuestions] = useState<Question[]>(DEFAULT_QUESTIONS);
  const [highScore, setHighScore] = useState(0);
  const [muted, setMuted] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressInfo>({
    distance: 0,
    nextGateIndex: 0,
    totalGates: 0,
    shield: false,
    speedLevel: 0,
  });
  const progressRef = useRef<ProgressInfo>(progress);
  const [panel, setPanel] = useState<"bank" | "character" | "history" | null>(null);
  const [lastSession, setLastSession] = useState<SessionSummary | null>(null);
  const [run, setRun] = useState<RunStats>(createRunStats);
  const runRef = useRef<RunStats>(run);
  const [quiz, setQuiz] = useState<{ mode: QuizMode; index: number; key: number } | null>(null);
  const quizKey = useRef(0);
  const [isNewHighScore, setIsNewHighScore] = useState(false);

  // Hydrate persisted data on the client only (avoids SSR/hydration mismatch).
  useEffect(() => {
    const p = loadPersisted();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCharacter(p.character);
    setQuestions(p.questions);
    setHighScore(p.highScore);
    setMuted(p.muted);
    setLastSession(p.lastSession);
  }, []);

  // audio: mute state + unlock the AudioContext on the first user gesture
  useEffect(() => {
    sound.setMuted(muted);
  }, [muted]);
  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // police siren loop while busted
  useEffect(() => {
    if (gameState !== "PAUSED_POLICE") return;
    sound.startSiren();
    return () => sound.stopSiren();
  }, [gameState]);

  // pause: Esc / P toggles, and auto-pause when the tab is hidden
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Escape" && e.code !== "KeyP") return;
      setGameState((s) => (s === "PLAYING" ? "PAUSED" : s === "PAUSED" ? "PLAYING" : s));
    };
    const onHidden = () => {
      if (document.hidden) setGameState((s) => (s === "PLAYING" ? "PAUSED" : s));
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, []);

  useEffect(() => {
    const list = timers.current;
    return () => list.forEach((id) => window.clearTimeout(id));
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  const showToast = useCallback(
    (msg: string) => {
      setToast(msg);
      later(() => setToast((cur) => (cur === msg ? null : cur)), 2200);
    },
    [later],
  );

  const toggleMute = () => {
    setMuted((m) => {
      const next = !m;
      try {
        localStorage.setItem(STORAGE_KEYS.muted, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const canPlay = questions.length >= MIN_QUESTIONS_TO_PLAY;

  const startRun = () => {
    runRef.current = createRunStats();
    setRun(runRef.current);
    setQuiz(null);
    setIsNewHighScore(false);
    setGameState("PLAYING");
  };

  const saveSession = (result: SessionSummary["result"], newHigh: boolean) => {
    const r = runRef.current;
    const attempts = r.correct + r.wrong + r.pass;
    const summary: SessionSummary = {
      endedAt: new Date().toISOString(),
      result,
      score: r.score,
      correct: r.correct,
      wrong: r.wrong,
      pass: r.pass,
      coins: r.coins,
      accuracy: attempts > 0 ? Math.round((r.correct / attempts) * 100) : 0,
      totalQuestions: questions.length,
      distance: progressRef.current.distance,
      newHighScore: newHigh,
    };
    setLastSession(summary);
    try {
      localStorage.setItem(STORAGE_KEYS.lastSession, JSON.stringify(summary));
    } catch {
      /* ignore */
    }
  };

  const goHome = () => {
    const midRun =
      gameState === "PLAYING" || gameState === "PAUSED" || gameState === "PAUSED_QUIZ" || gameState === "PAUSED_POLICE";
    if (midRun) saveSession("quit", false);
    setQuiz(null);
    setGameState("HOME");
  };

  const handleProgress = useCallback((p: ProgressInfo) => {
    progressRef.current = p;
    setProgress(p);
  }, []);

  const handlePlay = () => {
    if (!canPlay) {
      showToast(`Add at least ${MIN_QUESTIONS_TO_PLAY} questions in the Question Bank to play.`);
      return;
    }
    startRun();
  };

  // ---- Home panels ---------------------------------------------------------------
  const handleBankChange = (next: Question[]) => {
    setQuestions(next);
    try {
      sessionStorage.setItem(STORAGE_KEYS.questionBank, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const handleSaveCharacter = (cfg: CharacterConfig) => {
    setCharacter(cfg);
    try {
      localStorage.setItem(STORAGE_KEYS.character, JSON.stringify(cfg));
    } catch {
      /* ignore */
    }
    setPanel(null);
    showToast("Character saved");
  };

  const openPanel = (p: "bank" | "character" | "history") => {
    sound.click();
    setPanel(p);
  };

  // ---- Canvas events -> quiz engine --------------------------------------------
  const handleScore = useCallback((e: ScoreEvent) => {
    runRef.current = applyScoreEvent(runRef.current, e);
    setRun(runRef.current);
    if (e.kind === "correct") sound.correct();
    else if (e.kind === "wrong") sound.wrong();
    else if (e.kind === "pass") sound.pass();
    // coin sound is played by the 3D engine at pick-up time
  }, []);

  const handleCoin = useCallback(() => handleScore({ kind: "coin", delta: 10 }), [handleScore]);

  const openQuiz = (mode: QuizMode, index: number) => {
    quizKey.current += 1;
    setQuiz({ mode, index, key: quizKey.current });
    setGameState(mode === "GATE" ? "PAUSED_QUIZ" : "PAUSED_POLICE");
  };

  const handleGateReached = (i: number) => {
    if (!questions[i]) {
      canvasRef.current?.clearGate(i);
      return;
    }
    openQuiz("GATE", i);
  };

  const handleTrainCollision = (nextGateIndex: number) => {
    if (nextGateIndex >= questions.length) {
      // every question is already cleared: nothing to ask, just let the player go
      canvasRef.current?.releaseFromPolice();
      return;
    }
    openQuiz("POLICE", nextGateIndex);
  };

  /** Quiz solved / revealed: open (or remove) the physical gate and resume running. */
  const handleQuizResolve = (target: number, answeredIndex: number) => {
    if (quiz?.mode === "POLICE") canvasRef.current?.releaseFromPolice();
    canvasRef.current?.clearGate(target);
    // The police may have escalated to a later question that was then answered or revealed:
    // that question is done, so its gate disappears too (it is never asked twice).
    if (answeredIndex !== target) canvasRef.current?.clearGate(answeredIndex);
    sound.gateOpen();
    setQuiz(null);
    setGameState("PLAYING");
  };

  const handleFinish = () => {
    const finalScore = runRef.current.score;
    let previous = 0;
    try {
      previous = parseInt(localStorage.getItem(STORAGE_KEYS.highScore) ?? "0", 10) || 0;
    } catch {
      /* ignore */
    }
    const isNew = finalScore > previous;
    if (isNew) {
      try {
        localStorage.setItem(STORAGE_KEYS.highScore, String(finalScore));
      } catch {
        /* ignore */
      }
      setHighScore(finalScore);
    }
    setIsNewHighScore(isNew);
    saveSession("finished", isNew);
    sound.finish();
    setQuiz(null);
    setGameState("FINISH");
  };

  return (
    <main className="fixed inset-0 select-none overflow-hidden bg-sky-300 font-sans text-white [touch-action:none]">
      <style>{`
        @keyframes edutrain-pulse { 0%,100% { transform: scale(1) } 50% { transform: scale(1.06) } }
        @keyframes edutrain-float { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-6px) } }
      `}</style>

      <GameCanvas
        ref={canvasRef}
        gameState={gameState}
        character={character}
        questionCount={questions.length}
        onGateReached={handleGateReached}
        onTrainCollision={handleTrainCollision}
        onFinish={handleFinish}
        onProgress={handleProgress}
        onCoin={handleCoin}
      />

      {/* ------------------------------ HOME overlay ------------------------------ */}
      {gameState === "HOME" && (
        <div className="pointer-events-none absolute inset-0 flex flex-col">
          {/* Top bar */}
          <div className="flex items-start justify-between p-3 sm:p-5">
            <div className="flex gap-2">
              <RoundIconButton label={muted ? "Unmute audio" : "Mute audio"} onClick={toggleMute}>
                {muted ? <SpeakerOff className="h-7 w-7" /> : <SpeakerOn className="h-7 w-7" />}
              </RoundIconButton>
              <RoundIconButton label="Quick Guide" onClick={() => setShowGuide(true)}>
                <HelpIcon className="h-7 w-7" />
              </RoundIconButton>
            </div>
            <div className="flex flex-col items-end gap-2">
              <Pill>
                <TrophyIcon className="h-5 w-5 text-yellow-300" />
                <span className="text-yellow-300">HIGH SCORE</span>
                <span>{highScore.toLocaleString()}</span>
              </Pill>
              <Pill accent={canPlay}>
                {canPlay ? `Ready: ${questions.length} Questions` : `Need ${MIN_QUESTIONS_TO_PLAY}+ Questions`}
              </Pill>
            </div>
          </div>

          {/* Center: logo + play */}
          <div className="flex flex-col items-center px-4 pt-[2vh] text-center">
            <h1
              className="text-6xl font-black italic tracking-tight text-yellow-300 [text-shadow:0_4px_0_#c2410c,0_8px_0_#7c2d12,0_16px_22px_rgba(0,0,0,0.45)] [animation:edutrain-float_3s_ease-in-out_infinite] sm:text-8xl"
              aria-label="Edutrain"
            >
              EDUTRAIN
            </h1>
            <p className="mt-3 rounded-full bg-[#1e1b4b]/70 px-4 py-1 text-xs font-extrabold tracking-[0.25em] text-sky-200 sm:text-sm">
              RUN · ANSWER · LEARN
            </p>
            <button
              type="button"
              onClick={handlePlay}
              disabled={!canPlay}
              className="pointer-events-auto mt-6 rounded-full bg-[linear-gradient(to_bottom,#4ade80,#16a34a)] px-10 py-4 text-3xl font-black italic tracking-wide text-white shadow-[0_8px_0_#14532d,0_16px_26px_rgba(0,0,0,0.35)] ring-4 ring-white/70 [animation:edutrain-pulse_1.4s_ease-in-out_infinite] transition active:translate-y-1.5 active:shadow-[0_3px_0_#14532d] disabled:cursor-not-allowed disabled:opacity-60 disabled:[animation:none] sm:px-16 sm:py-5 sm:text-5xl"
            >
              TAP TO PLAY
            </button>
          </div>

          <div className="flex-1" />

          {/* Bottom navigation */}
          <nav
            aria-label="Main menu"
            className="grid grid-cols-3 gap-2 rounded-t-3xl border-t-4 border-yellow-300 bg-[#1e1b4b]/90 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-auto sm:mb-3 sm:w-full sm:max-w-xl sm:rounded-3xl sm:border-4 sm:p-3"
          >
            <NavButton label="QUESTION BANK" onClick={() => openPanel("bank")} icon={<BankIcon className="h-full w-full" />} />
            <NavButton label="CHARACTER" onClick={() => openPanel("character")} center icon={<CharacterIcon className="h-full w-full" />} />
            <NavButton label="HISTORY" onClick={() => openPanel("history")} icon={<HistoryIcon className="h-full w-full" />} />
          </nav>
        </div>
      )}

      {/* ---------------------------------- run HUD ---------------------------------- */}
      {(gameState === "PLAYING" ||
        gameState === "PAUSED" ||
        gameState === "PAUSED_QUIZ" ||
        gameState === "PAUSED_POLICE") && (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3 sm:p-5">
          <div className="flex flex-col items-start gap-2">
            <Pill>
              <span className="text-yellow-300">SCORE</span>
              <span>{run.score.toLocaleString()}</span>
            </Pill>
            <Pill>
              <span className="text-sky-300">
                Gate {Math.min(progress.nextGateIndex + 1, Math.max(progress.totalGates, 1))}/{progress.totalGates}
              </span>
              <span>{Math.floor(progress.distance)} m</span>
            </Pill>
            <div className="flex flex-wrap gap-2">
              <Pill>
                <span className="text-amber-300">COINS</span>
                <span>{run.coins}</span>
              </Pill>
              {progress.shield && (
                <Pill accent>
                  <span>SHIELD</span>
                </Pill>
              )}
              {progress.speedLevel > 0 && (
                <Pill>
                  <span className="text-orange-300">SPEED</span>
                  <span>Lv {progress.speedLevel + 1}</span>
                </Pill>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <RoundIconButton label={muted ? "Unmute audio" : "Mute audio"} onClick={toggleMute}>
              {muted ? <SpeakerOff className="h-7 w-7" /> : <SpeakerOn className="h-7 w-7" />}
            </RoundIconButton>
            {(gameState === "PLAYING" || gameState === "PAUSED") && (
              <RoundIconButton
                label={gameState === "PAUSED" ? "Resume" : "Pause"}
                onClick={() => setGameState((st) => (st === "PLAYING" ? "PAUSED" : "PLAYING"))}
              >
                <PauseIcon className="h-7 w-7" />
              </RoundIconButton>
            )}
          </div>
        </div>
      )}

      {gameState === "PAUSED" && (
        <PauseMenu
          muted={muted}
          onToggleMute={toggleMute}
          onResume={() => setGameState("PLAYING")}
          onQuit={goHome}
        />
      )}

      {/* ------------------------------ quiz pop-up ------------------------------ */}
      {quiz && (gameState === "PAUSED_QUIZ" || gameState === "PAUSED_POLICE") && (
        <QuizPopupModal
          key={quiz.key}
          mode={quiz.mode}
          targetIndex={quiz.index}
          questions={questions}
          score={run.score}
          onScore={handleScore}
          onResolve={handleQuizResolve}
        />
      )}

      {/* ------------------------------ finish summary ------------------------------ */}
      {gameState === "FINISH" && (
        <FinishModal
          questions={questions}
          stats={run}
          isNewHighScore={isNewHighScore}
          onPlayAgain={startRun}
          onBackToHome={goHome}
        />
      )}

      {gameState === "HOME" && panel === "bank" && (
        <QuestionBankModal questions={questions} onChange={handleBankChange} onClose={() => setPanel(null)} />
      )}
      {gameState === "HOME" && panel === "character" && (
        <CharacterCustomizer initial={character} onSave={handleSaveCharacter} onClose={() => setPanel(null)} />
      )}
      {gameState === "HOME" && panel === "history" && (
        <HistoryModal session={lastSession} onClose={() => setPanel(null)} />
      )}

      {showGuide && <GuideModal onClose={() => setShowGuide(false)} />}

      <div
        aria-live="polite"
        className="pointer-events-none absolute inset-x-0 bottom-28 flex justify-center px-4 sm:bottom-32"
      >
        {toast && (
          <div className="rounded-full bg-black/80 px-5 py-2 text-sm font-bold text-white shadow-lg">{toast}</div>
        )}
      </div>
    </main>
  );
}
