// Headless tests of the 3D game engine (fake renderer + fake DOM). Run with: npm run test:engine
import type * as THREE from "three";
import { GameEngine, type EngineCallbacks, type ProgressInfo } from "@/components/GameCanvas";
import type { GameState } from "@/types/game";

/* ------------------------------ minimal fake DOM ------------------------------ */
type Handler = (e: unknown) => void;
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.devicePixelRatio = 1;
g.requestAnimationFrame = () => 0;
g.cancelAnimationFrame = () => undefined;
g.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
g.document = {
  createElement: () => ({ width: 0, height: 0, getContext: () => null, style: {} }),
};
if (!g.addEventListener) g.addEventListener = () => undefined;
if (!g.removeEventListener) g.removeEventListener = () => undefined;

const handlers = new Map<string, Handler>();
const container = {
  clientWidth: 800,
  clientHeight: 600,
  style: {} as Record<string, string>,
  appendChild() {},
  addEventListener(type: string, fn: Handler) {
    handlers.set(type, fn);
  },
  removeEventListener() {},
};
const fakeRenderer = () =>
  ({
    domElement: { style: {}, remove() {} },
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    forceContextLoss() {},
  }) as unknown as THREE.WebGLRenderer;

/* --------------------------------- harness ---------------------------------- */
interface TrainI {
  group: { visible: boolean; position: { z: number; set(x: number, y: number, z: number): void } };
  kind: "FULL" | "LOW";
  x: number;
  homeZ: number;
  z: number;
  halfLen: number;
  height: number;
  moving: boolean;
  omega: number;
  phase: number;
  removed: boolean;
}
interface Internals {
  state: GameState;
  gates: Array<{ z: number; cleared: boolean }>;
  trains: TrainI[];
  coins: Array<{ alive: boolean }>;
  coinMesh: unknown;
  shieldPickups: unknown[];
  finishZ: number;
  pz: number;
  px: number;
  py: number;
  vy: number;
  speed: number;
  lane: number;
  rollTimer: number;
  crashed: boolean;
  shield: boolean;
  invuln: number;
  nextGate: number;
  clearedCount: number;
  waitingGate: number | null;
  time: number;
  update(dt: number): void;
  resetRun(): void;
  doJump(): void;
  moveLane(dir: -1 | 1): void;
  runSpeed(): number;
  speedLevel(): number;
  buildCollectibles(c: Array<[number, number, number]>, s: Array<[number, number]>): void;
}

/** Remove the randomly generated coins/shields so a test controls exactly what exists. */
const isolate = (e: Internals) => {
  e.trains.length = 0;
  e.coins = [];
  e.coinMesh = null;
  e.shieldPickups = [];
};

let passed = 0;
let failed = 0;
const eq = (name: string, got: unknown, expected: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n   got      ${JSON.stringify(got)}\n   expected ${JSON.stringify(expected)}`}`);
};
const near = (name: string, got: number, expected: number, tol: number) => {
  const ok = Math.abs(got - expected) <= tol;
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n   got ${got}, expected ${expected} ± ${tol}`}`);
};

function make(questionCount: number) {
  const log = { gates: [] as number[], collisions: [] as number[], finish: 0, coins: 0, progress: null as ProgressInfo | null };
  const cb: EngineCallbacks = {
    onGateReached: (i) => log.gates.push(i),
    onTrainCollision: (i) => log.collisions.push(i),
    onFinish: () => log.finish++,
    onProgress: (p) => (log.progress = p),
    onCoin: () => log.coins++,
  };
  const engine = new GameEngine(container as unknown as HTMLElement, cb, fakeRenderer);
  engine.setQuestionCount(questionCount);
  const e = engine as unknown as Internals;
  const step = (seconds: number) => {
    const n = Math.round(seconds * 60);
    for (let i = 0; i < n; i++) {
      e.time += 1 / 60;
      e.update(1 / 60);
    }
  };
  const stepUntil = (cond: () => boolean, maxSeconds = 60) => {
    for (let i = 0; i < maxSeconds * 60 && !cond(); i++) {
      e.time += 1 / 60;
      e.update(1 / 60);
    }
    return cond();
  };
  return { engine, e, log, step, stepUntil };
}

const mkTrain = (e: Internals, kind: "FULL" | "LOW", lane: number, z: number): TrainI => {
  const t: TrainI = {
    group: { visible: true, position: { z, set() {} } },
    kind,
    x: [-2.5, 0, 2.5][lane],
    homeZ: z,
    z,
    halfLen: kind === "FULL" ? 5.5 : 3,
    height: kind === "FULL" ? 3.2 : 0.95,
    moving: false,
    omega: 1,
    phase: 0,
    removed: false,
  };
  e.trains.push(t);
  return t;
};

/* ----------------------------------- tests ----------------------------------- */

// 1. layout
{
  const { e } = make(10);
  eq("10 gates, every 180 m", e.gates.map((x) => x.z), Array.from({ length: 10 }, (_, k) => -180 * (k + 1)));
  eq("finish line 180 m after the last gate", e.finishZ, -1980);
  eq("starts idle at the origin", [e.pz, e.px, e.state], [0, 0, "HOME"]);
}
{
  const { engine, e } = make(1);
  eq("1 question => gate at 180, finish at 360", [e.gates[0].z, e.finishZ], [-180, -360]);
  engine.setQuestionCount(0);
  eq("0 questions => no gates, finish at 180", [e.gates.length, e.finishZ], [0, -180]);
}

// 2. train layout fairness, over many random runs
{
  let ok = true;
  let rowsChecked = 0;
  let sawMoving = false;
  let sawLow = false;
  for (let run = 0; run < 25 && ok; run++) {
    const { e } = make(10);
    for (const t of e.trains) {
      if (t.moving) sawMoving = true;
      if (t.kind === "LOW") sawLow = true;
    }
    if (e.trains.some((t) => t.homeZ <= -1800)) ok = false; // none after the last gate
    const rows = new Map<number, Set<number>>();
    for (const t of e.trains) {
      const lane = [-2.5, 0, 2.5].indexOf(t.x);
      if (!rows.has(t.homeZ)) rows.set(t.homeZ, new Set());
      rows.get(t.homeZ)!.add(lane);
    }
    const zs = [...rows.keys()].sort((a, b) => b - a);
    const free = (z: number) => [0, 1, 2].filter((l) => !rows.get(z)?.has(l));
    for (const z of zs) {
      rowsChecked++;
      if (free(z).length < 1) ok = false;
    }
    // consecutive rows inside a segment keep a reachable lane (|diff| <= 1)
    for (let seg = 0; seg < 10; seg++) {
      for (let i = 1; i < 3; i++) {
        const a = -(180 * seg + 45 * i);
        const b = -(180 * seg + 45 * (i + 1));
        const fa = free(a);
        const fb = free(b);
        if (!fa.some((x) => fb.some((y) => Math.abs(x - y) <= 1))) ok = false;
      }
    }
  }
  eq("25 random layouts: always a free lane, reachable between rows, none after last gate", ok, true);
  eq("layouts include moving trains and jumpable low wagons", [sawMoving, sawLow], [true, true]);
  eq("rows were actually checked", rowsChecked > 500, true);
}

// 3. gate stop, clear, speed levels
{
  const { engine, e, log, stepUntil, step } = make(10);
  isolate(e);
  engine.setState("PLAYING");
  const reached = stepUntil(() => log.gates.length > 0);
  eq("reaches gate 0", [reached, log.gates], [true, [0]]);
  near("stops 1.3 m in front of the gate", e.pz, -180 + 1.3, 0.06);
  near("speed is 0 at the gate", e.speed, 0, 0.001);
  step(3);
  eq("never passes an uncleared gate and does not re-fire", [e.pz > -180, log.gates.length], [true, 1]);
  engine.clearGate(0);
  eq("clearGate marks it and advances the pointer", [e.gates[0].cleared, e.nextGate], [true, 1]);
  step(1);
  eq("resumes running after the gate opens", e.pz < -180 + 1.3 - 5, true);
  const reached2 = stepUntil(() => log.gates.length > 1);
  eq("reaches gate 1", [reached2, log.gates], [true, [0, 1]]);
  near("stops in front of gate 1", e.pz, -360 + 1.3, 0.06);
  eq("speed level 0 before 3 gates", [e.speedLevel(), e.runSpeed()], [0, 22]);
  engine.clearGate(1);
  stepUntil(() => log.gates.length > 2);
  engine.clearGate(2);
  eq("3 cleared gates => speed level 1, +2 m/s", [e.speedLevel(), e.runSpeed()], [1, 24]);
  step(4);
  near("running at the faster speed", e.speed, 24, 0.01);
  for (let k = 3; k < 6; k++) engine.clearGate(k);
  eq("6 cleared => level 2, 26 m/s", [e.speedLevel(), e.runSpeed()], [2, 26]);
  eq("progress callback reports speed level and gate pointer", [log.progress?.speedLevel, log.progress?.totalGates], [1, 10]);
  for (let k = 6; k < 10; k++) engine.clearGate(k);
  eq("speed never exceeds the cap", e.runSpeed() <= 32, true);
}

// 4. collision -> police callback -> release
{
  const { engine, e, log, stepUntil, step } = make(10);
  isolate(e);
  const t = mkTrain(e, "FULL", 1, -40);
  engine.setState("PLAYING");
  const hit = stepUntil(() => log.collisions.length > 0);
  eq("hitting a train fires onTrainCollision(next gate = 0)", [hit, log.collisions], [true, [0]]);
  eq("player is crashed and stopped", [e.crashed, e.speed], [true, 0]);
  near("player is pushed out to the train face (no clipping)", e.pz, -40 + 5.5 + 0.26, 0.05);
  engine.setState("PAUSED_POLICE");
  step(2);
  eq("frozen while busted, callback fired once", [e.pz > -35, log.collisions.length], [true, 1]);
  engine.releaseFromPolice();
  eq("release removes the train and grants invulnerability", [t.removed, t.group.visible, e.invuln > 1], [true, false, true]);
  engine.setState("PLAYING");
  step(3);
  eq("player runs on past where the train was", e.pz < -45, true);
  eq("no second collision after release", log.collisions.length, 1);
}

// 5. shield absorbs one crash with no police
{
  const { engine, e, log, stepUntil } = make(10);
  isolate(e);
  const t1 = mkTrain(e, "FULL", 1, -40);
  const t2 = mkTrain(e, "FULL", 1, -120);
  e.shield = true;
  engine.setState("PLAYING");
  stepUntil(() => e.pz < -60);
  eq("shield: first train destroyed, no police, shield used up", [t1.removed, log.collisions.length, e.shield, e.crashed], [true, 0, false, false]);
  const hit = stepUntil(() => log.collisions.length > 0);
  eq("second train (no shield) triggers police", [hit, t2.removed, log.collisions], [true, false, [0]]);
}

// 6. jumping: low wagon is jumpable, full train is not
{
  const run = (kind: "FULL" | "LOW", jump: boolean) => {
    const { engine, e, log, stepUntil } = make(10);
    isolate(e);
    mkTrain(e, kind, 1, -50);
    engine.setState("PLAYING");
    // `kind` decides the extent: LOW is 6 m long (-53..-47), FULL is 11 m (-55.5..-44.5)
    const jumpAt = kind === "LOW" ? -42.25 : -39.25;
    if (jump) {
      stepUntil(() => e.pz <= jumpAt);
      e.doJump();
    }
    stepUntil(() => e.pz < -70 || log.collisions.length > 0, 20);
    return log.collisions.length;
  };
  eq("LOW wagon + well-timed jump => cleared", run("LOW", true), 0);
  eq("LOW wagon without jumping => crash", run("LOW", false), 1);
  eq("FULL train cannot be jumped => crash", run("FULL", true), 1);
}

// 7. coins
{
  const { engine, e, log, stepUntil } = make(10);
  isolate(e);
  e.buildCollectibles([[0, 1.0, -30], [2.5, 1.0, -31], [0, 1.0, -60]], []);
  engine.setState("PLAYING");
  stepUntil(() => e.pz < -70);
  eq("coins in the player's lane are collected, others are not", [log.coins, e.coins.filter((c) => c.alive).length], [2, 1]);
}
{
  const { engine, e, log, stepUntil } = make(10);
  isolate(e);
  e.buildCollectibles([[0, 1.9, -30]], []);
  engine.setState("PLAYING");
  stepUntil(() => e.pz < -40);
  eq("a high coin (arc over a wagon) is missed when not jumping", log.coins, 0);
}

{
  const { engine, e, log, stepUntil } = make(10);
  isolate(e);
  e.buildCollectibles([[0, 1.9, -30]], []);
  engine.setState("PLAYING");
  stepUntil(() => e.pz <= -26.5);
  e.doJump();
  stepUntil(() => e.pz < -40);
  eq("the same high coin IS collected with a jump", log.coins, 1);
}

// 8. shield pick-up
{
  const { engine, e, log, stepUntil } = make(10);
  isolate(e);
  e.buildCollectibles([], [[0, -30]]);
  engine.setState("PLAYING");
  stepUntil(() => e.pz < -40);
  eq("walking through a shield pick-up activates it", [e.shield, log.progress?.shield ?? null].slice(0, 1), [true]);
}

// 9. finish
{
  const { engine, e, log, stepUntil, step } = make(1);
  isolate(e);
  engine.setState("PLAYING");
  stepUntil(() => log.gates.length > 0);
  engine.clearGate(0);
  const done = stepUntil(() => log.finish > 0);
  eq("crossing the finish line fires onFinish once", [done, log.finish], [true, 1]);
  engine.setState("FINISH");
  step(4);
  near("player decelerates to a stop after the finish", e.speed, 0, 0.001);
  eq("stopped shortly after the line, not at the gate", [e.pz < -360, e.pz > -400], [true, true]);
  eq("onFinish does not fire again", log.finish, 1);
}

// 9b. a gate cleared remotely (police escalation answered it) is never asked again
{
  const { engine, e, log, stepUntil } = make(10);
  isolate(e);
  engine.clearGate(9); // question 10 was already answered during a police quiz
  engine.setState("PLAYING");
  for (let k = 0; k < 9; k++) {
    stepUntil(() => log.gates.length > k);
    engine.clearGate(k);
  }
  const done = stepUntil(() => log.finish > 0, 120);
  eq("gate 10 never stops the player: gates 1-9 then straight to the finish", [log.gates, done], [[0, 1, 2, 3, 4, 5, 6, 7, 8], true]);
  eq("the removed gate is hidden", [e.gates[9].cleared, (e.gates[9] as unknown as { group: { visible: boolean } }).group.visible], [true, false]);
}
{
  const { engine, e, log, stepUntil } = make(3);
  isolate(e);
  engine.clearGate(1);
  engine.clearGate(2);
  engine.setState("PLAYING");
  stepUntil(() => log.gates.length > 0);
  engine.clearGate(0);
  const done = stepUntil(() => log.finish > 0, 60);
  eq("only gate 1 left: ask it, then run to the finish (gates 2 and 3 skipped)", [log.gates, done], [[0], true]);
}

// 10. pause freezes everything
{
  const { engine, e, step } = make(10);
  isolate(e);
  engine.setState("PLAYING");
  step(2);
  const z = e.pz;
  engine.setState("PAUSED");
  for (let i = 0; i < 120; i++) e.update(0); // the loop passes dt = 0 while paused
  eq("PAUSED: no movement", e.pz, z);
  engine.setState("PLAYING");
  step(1);
  eq("resumes from the same spot", e.pz < z, true);
}

// 11. lane switching and touch swipes
{
  const { engine, e, step } = make(10);
  isolate(e);
  engine.setState("PLAYING");
  step(0.5);
  e.moveLane(-1);
  step(0.5);
  near("lane switch reaches the left lane", e.px, -2.5, 0.01);
  e.moveLane(-1);
  eq("cannot leave the track", e.lane, 0);

  const down = handlers.get("pointerdown")!;
  const move = handlers.get("pointermove")!;
  const up = handlers.get("pointerup")!;
  const swipe = (dx: number, dy: number) => {
    down({ pointerId: 1, clientX: 200, clientY: 200 });
    move({ pointerId: 1, clientX: 200 + dx, clientY: 200 + dy });
    up({ pointerId: 1 });
  };
  swipe(60, 0);
  eq("swipe right => lane 1", e.lane, 1);
  swipe(60, 5);
  eq("swipe right again => lane 2", e.lane, 2);
  swipe(-60, 0);
  eq("swipe left => lane 1", e.lane, 1);
  swipe(5, -60);
  eq("swipe up => jump", e.vy > 0, true);
  step(1.2);
  swipe(0, 60);
  eq("swipe down => roll", e.rollTimer > 0, true);
  swipe(10, 8);
  eq("tiny drags are ignored", e.lane, 1);
  engine.setState("PAUSED");
  swipe(-60, 0);
  eq("swipes are ignored while paused", e.lane, 1);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
