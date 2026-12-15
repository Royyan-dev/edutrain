// Rule tests for PRD Section 6.D (scoring floor, gate quiz, police escalation).
// Run with: npm run test:logic
import {
  createQuizState,
  currentQuestionIndex,
  resolveQuizAction,
  resolvedQuestionIndex,
  type QuizAction,
  type QuizState,
} from "@/components/QuizPopupModal";
import { DEFAULT_QUESTIONS } from "@/lib/defaultQuestions";
import {
  applyScoreDelta,
  applyScoreEvent,
  buildPoliceSequence,
  createRunStats,
  type RunStats,
  type ScoreEvent,
} from "@/types/game";

let passed = 0;
let failed = 0;
const eq = (name: string, got: unknown, expected: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n   got      ${JSON.stringify(got)}\n   expected ${JSON.stringify(expected)}`}`);
};

const Q = DEFAULT_QUESTIONS;
const N = Q.length;

/** Plays a scripted list of actions. "wrong" always picks a wrong option not tried yet. */
function play(mode: "GATE" | "POLICE", k: number, actions: Array<"right" | "wrong" | "pass">, startScore = 0) {
  let s: QuizState = createQuizState(mode, k, N);
  let run: RunStats = { ...createRunStats(), score: startScore };
  const events: ScoreEvent[] = [];
  const revealed: number[] = [];
  const seen: number[] = [];
  for (const a of actions) {
    const qi = currentQuestionIndex(s);
    seen.push(qi);
    let action: QuizAction;
    if (a === "pass") action = { type: "PASS" };
    else if (a === "right") action = { type: "ANSWER", option: Q[qi].correctIndex };
    else {
      const option = [0, 1, 2, 3].find((o) => o !== Q[qi].correctIndex && !s.wrongPicks.includes(o)) ?? 0;
      action = { type: "ANSWER", option };
    }
    const r = resolveQuizAction(s, action, Q, run.score);
    s = r.state;
    if (r.event) {
      events.push(r.event);
      run = applyScoreEvent(run, r.event);
    }
    if (s.phase === "REVEAL" && s.revealIndex !== null) revealed.push(s.revealIndex);
  }
  return { s, run, events, revealed, seen };
}

// ---- score floor ----
eq("floor: 20 - 30 => 0", applyScoreDelta(20, -30), 0);
eq("floor: 0 - 50 => 0", applyScoreDelta(0, -50), 0);
eq("floor: 10 - 75 => 0", applyScoreDelta(10, -75), 0);
eq("floor then +100 => 100", applyScoreDelta(applyScoreDelta(0, -50), 100), 100);

// ---- police sequence ----
eq("sequence k=5, N=10", buildPoliceSequence(5, 10), [5, 6, 7, 8, 9, 5]);
eq("sequence k=last", buildPoliceSequence(9, 10), [9, 9]);
eq("sequence k=0, N=3", buildPoliceSequence(0, 3), [0, 1, 2, 0]);
eq("sequence N=1", buildPoliceSequence(0, 1), [0, 0]);

const W = (n: number) => Array<"wrong">(n).fill("wrong");

// ---- standard gate: 3 chances per question ----
let r = play("GATE", 2, ["right"]);
eq("gate correct first try: +100, CORRECT phase", [r.run.score, r.s.phase, r.events[0].delta], [100, "CORRECT", 100]);

r = play("GATE", 2, W(1), 100);
eq("gate 1 wrong: NO points lost, still asking, 2 chances left", [r.run.score, r.s.phase, r.events[0].delta, /2 chances left/.test(r.s.feedback?.text ?? "")], [100, "ASKING", 0, true]);
r = play("GATE", 2, W(2), 100);
eq("gate 2 wrongs: still no points lost, 1 chance left", [r.run.score, r.s.phase, /1 chance left/.test(r.s.feedback?.text ?? "")], [100, "ASKING", true]);
r = play("GATE", 2, ["wrong", "right"], 100);
eq("gate wrong then right: no deduction, +100", [r.run.score, r.s.phase], [200, "CORRECT"]);
r = play("GATE", 2, ["wrong", "wrong", "right"], 100);
eq("gate 2 wrongs then right on the 3rd chance: no deduction, +100", [r.run.score, r.s.phase], [200, "CORRECT"]);
r = play("GATE", 2, ["wrong", "wrong", "right"], 0);
eq("same from score 0: 0 -> 100", r.run.score, 100);

r = play("GATE", 2, W(3), 100);
eq("gate 3 wrongs: -30 once, answer revealed for the gate question", [r.run.score, r.s.phase, r.revealed], [70, "REVEAL", [2]]);
eq("gate 3 wrongs: penalty only on the 3rd event", r.events.map((e) => e.delta), [0, 0, -30]);
eq("gate 3 wrongs: counted as 3 wrong, question marked missed", [r.run.wrong, r.run.outcomes[2]], [3, "missed"]);
r = play("GATE", 2, W(3), 20);
eq("gate 3 wrongs from 20 floors at 0 (never negative)", r.run.score, 0);
r = play("GATE", 2, W(3), 0);
eq("gate 3 wrongs from 0 stays 0", r.run.score, 0);
r = play("GATE", 2, [...W(3), "right"], 100);
eq("after the reveal, further answers are ignored", [r.run.score, r.s.phase], [70, "REVEAL"]);
{
  // clicking an already-tried wrong option does nothing (chance is not wasted)
  let s = createQuizState("GATE", 2, N);
  const wrongOpt = [0, 1, 2, 3].find((o) => o !== Q[2].correctIndex) ?? 0;
  s = resolveQuizAction(s, { type: "ANSWER", option: wrongOpt }, Q, 100).state;
  const again = resolveQuizAction(s, { type: "ANSWER", option: wrongOpt }, Q, 100);
  eq("re-clicking a tried wrong option is ignored", [again.event, again.state.wrongPicks.length], [null, 1]);
}
r = play("GATE", 2, ["pass"], 30);
eq("gate pass from 30 floors to 0, reveals gate question", [r.run.score, r.s.phase, r.revealed], [0, "REVEAL", [2]]);
eq("gate pass counted", [r.run.pass, r.run.correct, r.run.wrong], [1, 0, 0]);
r = play("GATE", 2, ["wrong", "pass"], 100);
eq("pass after a wrong: only -50 (the wrong cost nothing)", r.run.score, 50);
eq("pass event is -50", play("GATE", 0, ["pass"]).events[0].delta, -50);

// ---- police: 3 chances per question, then escalate ----
r = play("POLICE", 5, ["right"]);
eq("police correct first try: +100, resolves k", [r.run.score, r.s.phase, r.s.target], [100, "CORRECT", 5]);
r = play("POLICE", 5, W(1), 40);
eq("police 1 wrong: same question, 2 chances left, no penalty", [currentQuestionIndex(r.s), r.run.score, r.s.phase], [5, 40, "ASKING"]);
r = play("POLICE", 5, W(2), 40);
eq("police 2 wrongs: still the same question", [currentQuestionIndex(r.s), r.run.score], [5, 40]);
r = play("POLICE", 5, ["wrong", "wrong", "right"], 40);
eq("police: right on the 3rd chance => +100, no deduction, target k", [r.run.score, r.s.phase, r.s.target], [140, "CORRECT", 5]);
r = play("POLICE", 5, W(3), 40);
eq("police 3 wrongs => next question (#7), fresh chances, no reveal, no penalty", [currentQuestionIndex(r.s), r.s.wrongPicks.length, r.run.score, r.revealed, r.s.phase], [6, 0, 40, [], "ASKING"]);
eq("police escalation emits no point deductions", r.events.map((e) => e.delta), [0, 0, 0]);
r = play("POLICE", 5, W(3 * 5), 40);
eq("3 wrongs on each of #6..#10 => back to k (the retry), no penalty yet", [currentQuestionIndex(r.s), r.s.step, r.run.score, r.s.phase, r.revealed], [5, 5, 40, "ASKING", []]);
r = play("POLICE", 5, W(3 * 6), 100);
eq("retry fail (3 more wrongs): -75, reveal ONLY k", [r.run.score, r.s.phase, r.revealed, r.s.revealIndex], [25, "REVEAL", [5], 5]);
eq("retry fail: question order is k, k+1 .. N, k", [...new Set(r.seen)], [5, 6, 7, 8, 9]);
eq("retry fail: never reveals questions after k", r.revealed.filter((i) => i > 5), []);
eq("retry fail: only the very last event is penalised", [r.events.slice(0, -1).every((e) => e.delta === 0), r.events[r.events.length - 1].delta], [true, -75]);
eq("retry fail marks k as missed, 18 wrongs counted", [r.run.outcomes[5], r.run.wrong], ["missed", 18]);
r = play("POLICE", 5, W(3 * 6), 20);
eq("retry fail from 20 floors at 0", r.run.score, 0);
r = play("POLICE", 5, [...W(3), "right"], 0);
eq("correct on the escalated question (#7): +100, target still k", [r.run.score, r.s.phase, r.s.target], [100, "CORRECT", 5]);
r = play("POLICE", 5, [...W(3), "wrong", "pass"], 120);
eq("pass mid-escalation reveals the CURRENT question (#7), -50", [r.run.score, r.revealed, r.s.target], [70, [6], 5]);
r = play("POLICE", 5, [...W(3 * 5), "wrong", "right"], 0);
eq("correct on the retry of k (after a wrong): +100, no -75", [r.run.score, r.s.phase], [100, "CORRECT"]);
r = play("POLICE", 9, W(6), 90);
eq("k = last question: 3 wrongs -> retry k -> 3 wrongs => -75, reveal k only", [r.run.score, r.revealed, [...new Set(r.seen)]], [15, [9], [9]]);
r = play("POLICE", 0, ["pass"], 10);
eq("police pass from 10 floors at 0", r.run.score, 0);

// ---- which gate(s) disappear when the quiz ends ----
r = play("GATE", 3, ["right"]);
eq("gate: resolved question is the gate itself", [resolvedQuestionIndex(r.s), r.s.target], [3, 3]);
r = play("GATE", 3, W(3));
eq("gate fail: resolved question is the gate itself", resolvedQuestionIndex(r.s), 3);
r = play("POLICE", 7, ["right"]);
eq("police: correct on k => only gate k", [resolvedQuestionIndex(r.s), r.s.target], [7, 7]);
r = play("POLICE", 7, [...W(3), ...W(3), "right"]);
eq("police: escalated to #10 (index 9) and answered => gate 10 must go too", [resolvedQuestionIndex(r.s), r.s.target], [9, 7]);
r = play("POLICE", 7, [...W(3), "wrong", "pass"]);
eq("police: pass on escalated #9 reveals it => gate 9 must go too", [resolvedQuestionIndex(r.s), r.s.target], [8, 7]);
r = play("POLICE", 7, W(3 * 4));
eq("police: retry fail reveals only k => only gate k", [resolvedQuestionIndex(r.s), r.s.phase], [7, "REVEAL"]);

// ---- accumulation ----
let run = createRunStats();
let min = Infinity;
const events: ScoreEvent[] = [
  { kind: "wrong", delta: -30, questionIndex: 0 },
  { kind: "pass", delta: -50, questionIndex: 0 },
  { kind: "wrong", delta: -75, questionIndex: 1 },
  { kind: "correct", delta: 100, questionIndex: 2 },
  { kind: "wrong", delta: -30, questionIndex: 3 },
  { kind: "wrong", delta: -75, questionIndex: 3 },
];
for (const e of events) {
  run = applyScoreEvent(run, e);
  min = Math.min(min, run.score);
}
eq("score is never negative at any point", min >= 0, true);
eq("final score after the sequence", run.score, 0);
eq("stats [correct, wrong, pass]", [run.correct, run.wrong, run.pass], [1, 4, 1]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
