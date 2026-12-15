"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { sound } from "@/lib/soundEffects";
import type { CharacterConfig, GameState } from "@/types/game";

/* -------------------------------------------------------------------------- */
/*  Public API                                                                */
/* -------------------------------------------------------------------------- */

export interface ProgressInfo {
  distance: number; // meters run
  nextGateIndex: number; // 0-based index of the next uncleared gate (== totalGates when none left)
  totalGates: number;
  shield: boolean; // Shield power-up currently active
  speedLevel: number; // +1 every 3 cleared gates
}

export interface GameCanvasProps {
  gameState: GameState;
  character: CharacterConfig;
  /** N = number of active questions. Spawns N gates + 1 finish line. */
  questionCount: number;
  /** Player stopped in front of gate `gateIndex` (0-based). Step 2: open the quiz here. */
  onGateReached?: (gateIndex: number) => void;
  /** Player hit a train while heading toward gate `nextGateIndex`. Step 2: start the police quiz. */
  onTrainCollision?: (nextGateIndex: number) => void;
  /** Player crossed the Finish Line. */
  onFinish?: () => void;
  onProgress?: (info: ProgressInfo) => void;
  /** A gold coin was collected (+10 pts). */
  onCoin?: () => void;
}

export interface GameCanvasHandle {
  /** Open/remove physical gate `gateIndex` (also works for gates far ahead, e.g. after police escape). */
  clearGate: (gateIndex: number) => void;
  /** Release the player after a train crash (removes the train they hit, short invulnerability). */
  releaseFromPolice: () => void;
}

/* -------------------------------------------------------------------------- */
/*  Constants                                                                 */
/* -------------------------------------------------------------------------- */

const LANE_X = [-2.5, 0, 2.5] as const;
const GATE_SPACING = 180;
const SPEED_STEP = 2; // m/s added every GATES_PER_SPEED_LEVEL cleared gates
const SPEED_MAX = 32;
const GATES_PER_SPEED_LEVEL = 3;
const SWIPE_THRESHOLD = 26; // px // meters between gates, and gate -> finish
const RUN_SPEED = 22; // m/s
const ACCEL = 30; // m/s^2
const GATE_DECEL = 40; // m/s^2 used for the smooth stop before a gate
const GATE_STOP_OFFSET = 1.3; // player.z stops this far in front of gate.z
const GRAVITY = 34;
const JUMP_VELOCITY = 13.5;
const ROLL_DURATION = 0.6;
const PLAYER_W = 0.64;
const PLAYER_D = 0.5;
const PLAYER_H = 1.75;
const PLAYER_H_ROLL = 0.85;
const TRAIN_W = 1.9; // collision width (visual is 2.1)
const FULL_LEN = 11;
const FULL_H = 3.2;
const LOW_LEN = 6;
const LOW_H = 0.95;
const MOVING_AMPLITUDE = 10;
const ROW_SPACING = 45;
const ROWS_PER_SEGMENT = 3;

const SKY = 0xbfe3ff;

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const moveToward = (v: number, target: number, step: number) =>
  v < target ? Math.min(target, v + step) : Math.max(target, v - step);

/** Shared geometry/material cache (disposed once, when the engine is destroyed). */
export class ResourceCache {
  private geos = new Map<string, THREE.BufferGeometry>();
  private mats = new Map<string, THREE.Material>();

  geo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
    let g = this.geos.get(key);
    if (!g) {
      g = make();
      this.geos.set(key, g);
    }
    return g as T;
  }

  box(w: number, h: number, d: number): THREE.BoxGeometry {
    return this.geo(`box:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
  }

  lambert(color: string | number, extra?: { emissive?: number }): THREE.MeshLambertMaterial {
    const key = `l:${color}:${extra?.emissive ?? ""}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshLambertMaterial({
        color: new THREE.Color(color),
        flatShading: true,
        ...(extra?.emissive !== undefined ? { emissive: new THREE.Color(extra.emissive) } : {}),
      });
      this.mats.set(key, m);
    }
    return m as THREE.MeshLambertMaterial;
  }

  basic(color: string | number): THREE.MeshBasicMaterial {
    const key = `b:${color}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color) });
      this.mats.set(key, m);
    }
    return m as THREE.MeshBasicMaterial;
  }

  dispose() {
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.geos.clear();
    this.mats.clear();
  }
}

interface Disposable {
  dispose(): void;
}

function mergedBoxes(
  parts: Array<{ w: number; h: number; d: number; x: number; y: number; z: number }>,
): THREE.BufferGeometry {
  const list = parts.map((p) => {
    const g = new THREE.BoxGeometry(p.w, p.h, p.d);
    g.translate(p.x, p.y, p.z);
    return g;
  });
  const merged = mergeGeometries(list, false);
  list.forEach((g) => g.dispose());
  return merged ?? new THREE.BufferGeometry();
}

function makeCanvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/* -------------------------------------------------------------------------- */
/*  Procedural character                                                      */
/* -------------------------------------------------------------------------- */

export interface CharacterRig {
  root: THREE.Group;
  body: THREE.Group;
  torso: THREE.Mesh;
  head: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  materials: THREE.Material[];
}

export function buildCharacter(cfg: CharacterConfig, cache: ResourceCache): CharacterRig {
  const materials: THREE.Material[] = [];
  const matMap = new Map<string, THREE.MeshLambertMaterial>();
  const mat = (color: string): THREE.MeshLambertMaterial => {
    let m = matMap.get(color);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color: new THREE.Color(color), flatShading: true });
      matMap.set(color, m);
      materials.push(m);
    }
    return m;
  };
  const part = (
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    color: string,
    x = 0,
    y = 0,
    z = 0,
  ) => {
    const m = new THREE.Mesh(cache.box(w, h, d), mat(color));
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  const female = cfg.gender === "female";
  const shoulderW = female ? 0.5 : 0.62;
  const hipW = female ? 0.5 : 0.54;
  const armW = female ? 0.13 : 0.17;
  const HIP_Y = 0.84;

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  // Torso + pelvis
  const torso = part(body, shoulderW, 0.58, 0.32, cfg.topColor, 0, 1.15, 0);
  part(body, hipW, 0.18, 0.3, cfg.bottomColor, 0, 0.84, 0);

  // Legs (pivot at hip)
  const makeLeg = (side: -1 | 1) => {
    const g = new THREE.Group();
    g.position.set(side * (female ? 0.12 : 0.13), HIP_Y, 0);
    part(g, 0.22, 0.72, 0.26, cfg.bottomColor, 0, -0.36, 0);
    part(g, 0.25, 0.12, 0.4, cfg.shoeColor, 0, -0.78, -0.07);
    body.add(g);
    return g;
  };
  const legL = makeLeg(-1);
  const legR = makeLeg(1);

  // Arms (pivot at shoulder)
  const makeArm = (side: -1 | 1) => {
    const g = new THREE.Group();
    g.position.set(side * (shoulderW / 2 + armW / 2 + 0.02), 1.38, 0);
    part(g, armW, 0.26, armW, cfg.topColor, 0, -0.13, 0);
    part(g, armW - 0.03, 0.36, armW - 0.03, cfg.skinColor, 0, -0.44, 0);
    body.add(g);
    return g;
  };
  const armL = makeArm(-1);
  const armR = makeArm(1);

  // Head
  const head = new THREE.Group();
  head.position.set(0, 1.65, 0);
  body.add(head);
  part(head, 0.38, 0.4, 0.38, cfg.skinColor);
  part(head, 0.05, 0.1, 0.06, cfg.skinColor, -0.21, -0.01, 0); // ears
  part(head, 0.05, 0.1, 0.06, cfg.skinColor, 0.21, -0.01, 0);
  part(head, 0.05, 0.07, 0.02, "#1f2937", -0.09, 0.03, -0.191); // eyes
  part(head, 0.05, 0.07, 0.02, "#1f2937", 0.09, 0.03, -0.191);
  if (female) part(head, 0.08, 0.025, 0.02, "#be123c", 0, -0.1, -0.191);

  // Hair
  const hc = cfg.hairColor;
  part(head, 0.42, 0.12, 0.42, hc, 0, 0.19, 0); // top cap
  part(head, 0.42, 0.06, 0.06, hc, 0, 0.14, -0.2); // fringe
  switch (cfg.hairStyle) {
    case "short":
      part(head, 0.42, 0.26, 0.08, hc, 0, 0.06, 0.2);
      break;
    case "spiky": {
      part(head, 0.42, 0.2, 0.08, hc, 0, 0.1, 0.2);
      const cone = cache.geo("cone:spike", () => new THREE.ConeGeometry(0.07, 0.22, 4));
      const spots: Array<[number, number, number, number]> = [
        [0, 0.34, 0, 0],
        [-0.14, 0.31, -0.1, 0.35],
        [0.14, 0.31, -0.1, -0.35],
        [-0.14, 0.31, 0.1, 0.35],
        [0.14, 0.31, 0.1, -0.35],
        [0, 0.3, 0.17, 0],
      ];
      for (const [x, y, z, rz] of spots) {
        const s = new THREE.Mesh(cone, mat(hc));
        s.position.set(x, y, z);
        s.rotation.z = rz;
        head.add(s);
      }
      break;
    }
    case "ponytail": {
      part(head, 0.42, 0.26, 0.08, hc, 0, 0.06, 0.2);
      const tail = new THREE.Group();
      tail.position.set(0, 0.12, 0.24);
      tail.rotation.x = 0.55;
      part(tail, 0.1, 0.36, 0.1, hc, 0, -0.18, 0.02);
      part(tail, 0.13, 0.05, 0.13, "#f472b6", 0, 0, 0);
      head.add(tail);
      break;
    }
    case "bob":
      part(head, 0.48, 0.36, 0.1, hc, 0, -0.02, 0.2);
      part(head, 0.07, 0.34, 0.42, hc, -0.225, -0.01, 0.02);
      part(head, 0.07, 0.34, 0.42, hc, 0.225, -0.01, 0.02);
      break;
  }

  // Accessories
  if (cfg.accessory === "cap") {
    part(head, 0.45, 0.16, 0.45, "#e11d48", 0, 0.22, 0);
    const visor = part(head, 0.4, 0.035, 0.22, "#be123c", 0, 0.16, -0.3);
    visor.rotation.x = 0.12;
  } else if (cfg.accessory === "headset") {
    const band = new THREE.Mesh(
      cache.geo("torus:headset", () => new THREE.TorusGeometry(0.245, 0.02, 5, 14, Math.PI)),
      mat("#1f2937"),
    );
    band.position.set(0, 0.02, 0);
    head.add(band);
    const cup = cache.geo("cyl:cup", () => new THREE.CylinderGeometry(0.085, 0.085, 0.07, 8));
    for (const s of [-1, 1]) {
      const c = new THREE.Mesh(cup, mat("#22d3ee"));
      c.rotation.z = Math.PI / 2;
      c.position.set(s * 0.245, 0, 0);
      head.add(c);
    }
    part(head, 0.02, 0.02, 0.17, "#1f2937", -0.22, -0.09, -0.1);
    part(head, 0.04, 0.04, 0.04, "#22d3ee", -0.22, -0.09, -0.2);
  }

  return { root, body, torso, head, armL, armR, legL, legR, materials };
}

export type PoseMode = "idle" | "run" | "jump" | "roll" | "stumble" | "cheer";

export function poseCharacter(rig: CharacterRig, mode: PoseMode, t: number, strafeLean: number) {
  const { body, torso, head, armL, armR, legL, legR } = rig;
  // reset
  body.position.set(0, 0, 0);
  body.rotation.set(0, 0, 0);
  body.scale.set(1, 1, 1);
  torso.scale.set(1, 1, 1);
  head.rotation.set(0, 0, 0);
  armL.rotation.set(0, 0, 0);
  armR.rotation.set(0, 0, 0);
  legL.rotation.set(0, 0, 0);
  legR.rotation.set(0, 0, 0);

  switch (mode) {
    case "idle": {
      // subtle warm-up: breathing, knee bounce, arm swing, looking around
      torso.scale.y = 1 + Math.sin(t * 2.2) * 0.015;
      body.position.y = -Math.abs(Math.sin(t * 3)) * 0.035;
      armL.rotation.x = Math.sin(t * 3) * 0.18;
      armR.rotation.x = -Math.sin(t * 3) * 0.18;
      armL.rotation.z = 0.08;
      armR.rotation.z = -0.08;
      legL.rotation.x = Math.abs(Math.sin(t * 3)) * 0.1;
      legR.rotation.x = Math.abs(Math.sin(t * 3)) * 0.1;
      head.rotation.y = Math.sin(t * 0.9) * 0.25;
      break;
    }
    case "run": {
      const p = t * 13;
      legL.rotation.x = Math.sin(p) * 0.95;
      legR.rotation.x = -Math.sin(p) * 0.95;
      armL.rotation.x = -Math.sin(p) * 0.9;
      armR.rotation.x = Math.sin(p) * 0.9;
      body.position.y = Math.abs(Math.sin(p)) * 0.07;
      body.rotation.x = -0.14;
      body.rotation.z = strafeLean;
      break;
    }
    case "jump": {
      legL.rotation.x = 0.7;
      legR.rotation.x = -0.35;
      armL.rotation.x = 2.5;
      armR.rotation.x = 2.5;
      body.rotation.x = -0.08;
      body.rotation.z = strafeLean;
      break;
    }
    case "roll": {
      body.scale.y = 0.55;
      body.rotation.x = -0.55;
      legL.rotation.x = 0.9;
      legR.rotation.x = 0.9;
      armL.rotation.x = 0.6;
      armR.rotation.x = 0.6;
      break;
    }
    case "stumble": {
      body.rotation.x = 0.25;
      body.rotation.z = Math.sin(t * 28) * 0.08;
      armL.rotation.x = 2.8;
      armR.rotation.x = 2.8;
      armL.rotation.z = 0.3;
      armR.rotation.z = -0.3;
      head.rotation.x = -0.2;
      break;
    }
    case "cheer": {
      const hop = Math.abs(Math.sin(t * 6));
      body.position.y = hop * 0.25;
      armL.rotation.x = 3.0 + Math.sin(t * 12) * 0.2;
      armR.rotation.x = 3.0 - Math.sin(t * 12) * 0.2;
      armL.rotation.z = 0.25;
      armR.rotation.z = -0.25;
      legL.rotation.x = hop * 0.3;
      legR.rotation.x = -hop * 0.3;
      break;
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  World objects                                                             */
/* -------------------------------------------------------------------------- */

type TrainKind = "FULL" | "LOW";

interface Train {
  group: THREE.Group;
  kind: TrainKind;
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

interface Gate {
  index: number;
  z: number;
  group: THREE.Group;
  barrier: THREE.Group;
  cleared: boolean;
  openT: number; // 0..1 roll-up progress, <0 means not opening
}

interface Building {
  mesh: THREE.Mesh;
  side: -1 | 1;
  depth: number;
}

const BODY_COLORS = ["#2563eb", "#16a34a", "#0891b2", "#7c3aed", "#475569", "#0d9488"];
const MOVING_COLORS = ["#ef4444", "#f97316"];

/* -------------------------------------------------------------------------- */
/*  Engine                                                                    */
/* -------------------------------------------------------------------------- */

export interface EngineCallbacks {
  onGateReached: (i: number) => void;
  onTrainCollision: (i: number) => void;
  onFinish: () => void;
  onProgress: (p: ProgressInfo) => void;
  onCoin: () => void;
}

export class GameEngine {
  private readonly container: HTMLElement;
  private readonly cb: EngineCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(48, 1, 0.1, 260);
  private readonly cache = new ResourceCache();
  private readonly resizeObserver: ResizeObserver;

  private raf = 0;
  private lastTime = 0;
  private time = 0;
  private progressTimer = 0;
  private disposed = false;

  private state: GameState = "HOME";
  private questionCount = 0;
  private layoutDirty = true;
  private characterKey = "";
  private rig: CharacterRig | null = null;
  private readonly playerGroup = new THREE.Group();
  private readonly shadow: THREE.Mesh;
  private readonly shieldMesh: THREE.Mesh;
  private shield = false;
  private clearedCount = 0;
  private invulnBlink = false;
  private coins: Array<{ x: number; y: number; z: number; alive: boolean }> = [];
  private coinMesh: THREE.InstancedMesh | null = null;
  private shieldPickups: Array<{ group: THREE.Group; x: number; z: number; taken: boolean }> = [];
  private readonly tmpM = new THREE.Matrix4();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpP = new THREE.Vector3();
  private readonly tmpS = new THREE.Vector3(1, 1, 1);
  private readonly axisY = new THREE.Vector3(0, 1, 0);
  private swipe: { id: number; x: number; y: number } | null = null;
  private readonly sirenRed = new THREE.PointLight(0xff2222, 0, 16, 2);
  private readonly sirenBlue = new THREE.PointLight(0x2255ff, 0, 16, 2);

  // static world
  private readonly trackGroup = new THREE.Group();
  private readonly followGroup = new THREE.Group(); // ground/ballast/rails follow player z
  private buildings: Building[] = [];
  private buildingTexture: THREE.CanvasTexture | null = null;
  private readonly buildingDisposables: Disposable[] = [];
  private static readonly BUILDINGS_PER_SIDE = 14;
  private static readonly BUILDING_STEP = 24;

  // per-run world
  private runGroup = new THREE.Group();
  private runDisposables: Disposable[] = [];
  private trains: Train[] = [];
  private gates: Gate[] = [];
  private finishZ = -GATE_SPACING;

  // player simulation
  private px = 0;
  private py = 0;
  private pz = 0;
  private vy = 0;
  private speed = 0;
  private lane = 1;
  private rollTimer = 0;
  private queuedRoll = false;
  private invuln = 0;
  private crashed = false;
  private crashTrain: Train | null = null;
  private finished = false;
  private waitingGate: number | null = null;
  private nextGate = 0;

  // camera
  private camMix = 0;

  private readonly onKeyDown = (e: KeyboardEvent) => this.handleKey(e);
  private readonly onPointerDown = (e: PointerEvent) => {
    this.swipe = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  private readonly onPointerMove = (e: PointerEvent) => {
    const s = this.swipe;
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (Math.max(ax, ay) < SWIPE_THRESHOLD) return;
    // re-arm from the current point so one long drag can chain several swipes
    s.x = e.clientX;
    s.y = e.clientY;
    if (!this.canControl()) return;
    if (ax > ay) this.moveLane(dx < 0 ? -1 : 1);
    else if (dy < 0) this.doJump();
    else this.doRoll();
  };
  private readonly onPointerEnd = (e: PointerEvent) => {
    if (this.swipe && this.swipe.id === e.pointerId) this.swipe = null;
  };

  constructor(container: HTMLElement, cb: EngineCallbacks, createRenderer?: () => THREE.WebGLRenderer) {
    this.container = container;
    this.cb = cb;

    // `createRenderer` is only used by the headless tests; the app always uses the default.
    this.renderer =
      createRenderer?.() ?? new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const el = this.renderer.domElement;
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.display = "block";
    container.appendChild(el);

    this.scene.background = new THREE.Color(SKY);
    this.scene.fog = new THREE.Fog(SKY, 60, 215);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a96a3, 2.3);
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.6);
    sun.position.set(-6, 14, 8);
    this.scene.add(hemi, sun);
    this.scene.add(this.sirenRed, this.sirenBlue);

    this.buildStaticWorld();
    this.scene.add(this.runGroup);

    // player
    this.scene.add(this.playerGroup);
    const shadowGeo = new THREE.CircleGeometry(0.55, 14);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadow = new THREE.Mesh(
      shadowGeo,
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }),
    );
    this.shadow.position.y = 0.07;
    this.scene.add(this.shadow);

    this.shieldMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.2, 1),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.22, depthWrite: false }),
    );
    this.shieldMesh.position.y = 0.95;
    this.shieldMesh.visible = false;
    this.playerGroup.add(this.shieldMesh);

    this.resetRun();

    window.addEventListener("keydown", this.onKeyDown);
    container.style.touchAction = "none";
    container.addEventListener("pointerdown", this.onPointerDown);
    container.addEventListener("pointermove", this.onPointerMove);
    container.addEventListener("pointerup", this.onPointerEnd);
    container.addEventListener("pointercancel", this.onPointerEnd);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.lastTime = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  /* ----------------------------- public setters ---------------------------- */

  setState(next: GameState) {
    const prev = this.state;
    if (next === prev) return;
    this.state = next;
    if (next === "HOME") {
      this.resetRun();
    } else if (next === "PLAYING" && (prev === "FINISH" || this.layoutDirty)) {
      this.resetRun();
    }
  }

  setQuestionCount(n: number) {
    const count = Math.max(0, Math.floor(n));
    if (count === this.questionCount) return;
    this.questionCount = count;
    this.layoutDirty = true;
    if (this.state === "HOME") this.resetRun();
  }

  setCharacter(cfg: CharacterConfig) {
    const key = JSON.stringify(cfg);
    if (key === this.characterKey) return;
    this.characterKey = key;
    if (this.rig) {
      this.playerGroup.remove(this.rig.root);
      this.rig.materials.forEach((m) => m.dispose());
    }
    this.rig = buildCharacter(cfg, this.cache);
    this.playerGroup.add(this.rig.root);
  }

  clearGate(index: number) {
    const gate = this.gates[index];
    if (!gate || gate.cleared) return;
    gate.cleared = true;
    const levelBefore = this.speedLevel();
    this.clearedCount++;
    if (this.speedLevel() > levelBefore) sound.speedUp();
    if (this.waitingGate === index) this.waitingGate = null;
    if (Math.abs(gate.z - this.pz) > 25) {
      gate.group.visible = false; // far ahead: just remove it
      gate.openT = 1;
    } else {
      gate.openT = 0;
    }
    this.advanceGatePointer();
  }

  releaseFromPolice() {
    if (!this.crashed) return;
    if (this.crashTrain) {
      this.crashTrain.removed = true;
      this.crashTrain.group.visible = false;
      this.crashTrain = null;
    }
    this.crashed = false;
    this.invuln = 1.6;
    this.invulnBlink = true;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("keydown", this.onKeyDown);
    this.container.removeEventListener("pointerdown", this.onPointerDown);
    this.container.removeEventListener("pointermove", this.onPointerMove);
    this.container.removeEventListener("pointerup", this.onPointerEnd);
    this.container.removeEventListener("pointercancel", this.onPointerEnd);
    sound.stopSiren();
    (this.shieldMesh.material as THREE.Material).dispose();
    (this.shadow.material as THREE.Material).dispose();
    this.resizeObserver.disconnect();
    this.clearRunObjects();
    if (this.rig) this.rig.materials.forEach((m) => m.dispose());
    this.buildingDisposables.forEach((d) => d.dispose());
    this.cache.dispose();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
      }
    });
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  /* ------------------------------- static world ---------------------------- */

  private buildStaticWorld() {
    const c = this.cache;
    this.scene.add(this.trackGroup, this.followGroup);

    // ground, ballast, sidewalks (follow the player's z, uniform color so no seams)
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(500, 520).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: 0x5d6673 }),
    );
    ground.position.y = -0.02;
    const ballast = new THREE.Mesh(c.box(8.8, 0.08, 520), c.lambert("#8c8374"));
    const walkL = new THREE.Mesh(c.box(3.6, 0.35, 520), c.lambert("#b8bec6"));
    const walkR = walkL.clone();
    walkL.position.set(-6.4, 0.1, 0);
    walkR.position.set(6.4, 0.1, 0);
    this.followGroup.add(ground, ballast, walkL, walkR);

    // rails (2 per lane)
    const railGeo = c.box(0.1, 0.12, 520);
    const railMat = c.lambert("#d1d5db");
    for (const lx of LANE_X) {
      for (const off of [-0.72, 0.72]) {
        const rail = new THREE.Mesh(railGeo, railMat);
        rail.position.set(lx + off, 0.1, 0);
        this.followGroup.add(rail);
      }
    }

    // sleepers: one InstancedMesh snapped to 2 m steps => looks static in world space
    const SPACING = 2;
    const perLane = 130;
    const sleepers = new THREE.InstancedMesh(
      c.box(2.4, 0.07, 0.3),
      c.lambert("#5b4636"),
      perLane * LANE_X.length,
    );
    const m4 = new THREE.Matrix4();
    let n = 0;
    for (const lx of LANE_X) {
      for (let i = 0; i < perLane; i++) {
        m4.makeTranslation(lx, 0.075, 40 - i * SPACING);
        sleepers.setMatrixAt(n++, m4);
      }
    }
    sleepers.instanceMatrix.needsUpdate = true;
    sleepers.frustumCulled = false;
    this.trackGroup.add(sleepers);

    // windows texture for buildings
    this.buildingTexture = makeCanvasTexture(64, 64, (ctx, w, h) => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "rgba(35,55,85,0.55)";
      ctx.fillRect(14, 12, 36, 38);
    });
    this.buildingTexture.wrapS = THREE.RepeatWrapping;
    this.buildingTexture.wrapT = THREE.RepeatWrapping;
    this.buildingDisposables.push(this.buildingTexture);

    // buildings (recycled)
    const rng = mulberry32(1234);
    const palette = ["#f9c784", "#9bc1bc", "#e6a4b4", "#a0c4ff", "#cdb4db", "#f4a261", "#bde0fe"];
    const total = GameEngine.BUILDINGS_PER_SIDE;
    for (const side of [-1, 1] as const) {
      for (let i = 0; i < total; i++) {
        const w = 7 + rng() * 6;
        const h = 9 + rng() * 26;
        const d = 9 + rng() * 6;
        const tex = this.buildingTexture.clone();
        tex.needsUpdate = true;
        tex.repeat.set(w / 4, h / 4);
        this.buildingDisposables.push(tex);
        const material = new THREE.MeshLambertMaterial({
          color: new THREE.Color(palette[Math.floor(rng() * palette.length)]),
          map: tex,
        });
        this.buildingDisposables.push(material);
        const mesh = new THREE.Mesh(c.box(1, 1, 1), material);
        mesh.scale.set(w, h, d);
        const x = side * (10.5 + w / 2 + rng() * 4);
        mesh.position.set(x, h / 2, 30 - i * GameEngine.BUILDING_STEP);
        this.scene.add(mesh);
        this.buildings.push({ mesh, side, depth: d });
      }
    }

    // decorative parked trains behind the start (visible from the Home camera, never collidable)
    const decor = new THREE.Group();
    const a = this.createTrain("FULL", "#2563eb");
    a.position.set(-2.5, 0, 30);
    const b = this.createTrain("FULL", "#16a34a");
    b.position.set(2.5, 0, 52);
    const d3 = this.createTrain("LOW", "#475569");
    d3.position.set(2.5, 0, 28);
    decor.add(a, b, d3);
    this.scene.add(decor);
  }

  private createTrain(kind: TrainKind, color: string): THREE.Group {
    const c = this.cache;
    const g = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      g.add(m);
      return m;
    };

    if (kind === "FULL") {
      const L = FULL_LEN;
      add(c.box(1.9, 0.35, L - 1), c.lambert("#1f2937"), 0, 0.42, 0);
      add(c.box(2.1, 2.45, L), c.lambert(color), 0, 1.825, 0);
      add(c.box(1.9, 0.18, L - 0.4), c.lambert("#e5e7eb"), 0, 3.14, 0);
      add(c.box(2.12, 0.28, L + 0.02), c.lambert("#f8fafc"), 0, 1.15, 0);
      const winGeo = c.geo("train:windows", () => {
        const parts: Array<{ w: number; h: number; d: number; x: number; y: number; z: number }> = [];
        for (const sx of [-1.06, 1.06]) {
          for (let i = -2; i <= 2; i++) parts.push({ w: 0.04, h: 0.8, d: 1.3, x: sx, y: 2.35, z: i * 2.0 });
        }
        for (const sz of [-1, 1]) parts.push({ w: 1.6, h: 0.8, d: 0.04, x: 0, y: 2.3, z: sz * (L / 2 + 0.02) });
        return mergedBoxes(parts);
      });
      add(winGeo, c.lambert("#0f172a"));
      const lightGeo = c.geo("train:lights", () => {
        const parts: Array<{ w: number; h: number; d: number; x: number; y: number; z: number }> = [];
        for (const sz of [-1, 1]) {
          for (const sx of [-0.6, 0.6]) parts.push({ w: 0.4, h: 0.28, d: 0.06, x: sx, y: 0.95, z: sz * (L / 2 + 0.03) });
        }
        return mergedBoxes(parts);
      });
      add(lightGeo, c.basic("#fde68a"));
    } else {
      const L = LOW_LEN;
      add(c.box(2.0, 0.3, L), c.lambert("#374151"), 0, 0.4, 0);
      add(c.box(2.1, 0.1, L), c.lambert("#6b7280"), 0, 0.6, 0);
      add(c.box(1.7, 0.3, 2.4), c.lambert("#facc15"), 0, 0.8, -1.4);
      add(c.box(1.7, 0.3, 2.4), c.lambert("#facc15"), 0, 0.8, 1.4);
    }
    return g;
  }

  /* ------------------------------- run world ------------------------------- */

  private clearRunObjects() {
    this.scene.remove(this.runGroup);
    this.runDisposables.forEach((d) => d.dispose());
    this.runDisposables = [];
    this.trains = [];
    this.gates = [];
    this.coins = [];
    this.coinMesh = null;
    this.shieldPickups = [];
    this.runGroup = new THREE.Group();
    this.scene.add(this.runGroup);
  }

  private track<T extends Disposable>(d: T): T {
    this.runDisposables.push(d);
    return d;
  }

  private resetRun() {
    this.clearRunObjects();
    this.px = 0;
    this.py = 0;
    this.pz = 0;
    this.vy = 0;
    this.speed = 0;
    this.lane = 1;
    this.rollTimer = 0;
    this.queuedRoll = false;
    this.invuln = 0;
    this.crashed = false;
    this.crashTrain = null;
    this.finished = false;
    this.waitingGate = null;
    this.nextGate = 0;
    this.shield = false;
    this.clearedCount = 0;
    this.invulnBlink = false;
    this.layoutDirty = false;

    const N = this.questionCount;
    this.finishZ = -GATE_SPACING * (N + 1);

    for (let k = 0; k < N; k++) this.createGate(k, N);
    this.createFinish();
    this.generateTrains(N);
  }

  private createGate(index: number, total: number) {
    const z = -GATE_SPACING * (index + 1);
    const group = new THREE.Group();
    group.position.set(0, 0, z);
    const c = this.cache;

    // pillars + sign beam
    const pillarMat = c.lambert("#1e3a8a");
    for (const sx of [-4.3, 4.3]) {
      const p = new THREE.Mesh(c.box(0.7, 5.6, 0.8), pillarMat);
      p.position.set(sx, 2.8, 0);
      group.add(p);
    }
    const signTex = this.track(
      makeCanvasTexture(1024, 256, (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, "#2563eb");
        g.addColorStop(1, "#1e3a8a");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "#fde047";
        ctx.lineWidth = 10;
        ctx.strokeRect(8, 8, w - 16, h - 16);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "900 110px system-ui, sans-serif";
        ctx.fillText(`QUESTION ${index + 1} / ${total}`, w / 2, h * 0.4);
        ctx.fillStyle = "#fde047";
        ctx.font = "800 54px system-ui, sans-serif";
        ctx.fillText("ANSWER TO OPEN THE GATE", w / 2, h * 0.78);
      }),
    );
    const beam = new THREE.Mesh(c.box(9.3, 1.5, 0.8), pillarMat);
    beam.position.set(0, 5.35, 0);
    group.add(beam);
    const signMat = this.track(new THREE.MeshBasicMaterial({ map: signTex }));
    const signGeo = this.track(new THREE.PlaneGeometry(8.8, 1.3));
    const sign = new THREE.Mesh(signGeo, signMat);
    sign.position.set(0, 5.35, 0.41);
    group.add(sign);

    // full-lane barrier (roll-up shutter, pivot at the top)
    const barrier = new THREE.Group();
    barrier.position.set(0, 3.6, 0);
    const panelTex = this.track(
      makeCanvasTexture(512, 256, (ctx, w, h) => {
        ctx.fillStyle = "rgba(56,189,248,0.55)";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "900 170px system-ui, sans-serif";
        ctx.fillText(`Q${index + 1}`, w / 2, h / 2);
      }),
    );
    const panelMat = this.track(
      new THREE.MeshBasicMaterial({ map: panelTex, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
    );
    const panelGeo = this.track(new THREE.PlaneGeometry(7.9, 3.4));
    const panel = new THREE.Mesh(panelGeo, panelMat);
    panel.position.set(0, -1.7, 0);
    barrier.add(panel);
    const stripeTex = this.track(
      makeCanvasTexture(256, 32, (ctx, w, h) => {
        ctx.fillStyle = "#facc15";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#111827";
        for (let x = -h; x < w + h; x += 48) {
          ctx.beginPath();
          ctx.moveTo(x, h);
          ctx.lineTo(x + 24, h);
          ctx.lineTo(x + 24 + h, 0);
          ctx.lineTo(x + h, 0);
          ctx.closePath();
          ctx.fill();
        }
      }),
    );
    stripeTex.wrapS = THREE.RepeatWrapping;
    stripeTex.repeat.set(6, 1);
    const stripeMat = this.track(new THREE.MeshBasicMaterial({ map: stripeTex }));
    const stripeGeo = this.track(new THREE.BoxGeometry(7.9, 0.28, 0.5));
    for (const y of [-0.15, -1.7, -3.25]) {
      const bar = new THREE.Mesh(stripeGeo, stripeMat);
      bar.position.set(0, y, 0);
      barrier.add(bar);
    }
    group.add(barrier);

    this.runGroup.add(group);
    this.gates.push({ index, z, group, barrier, cleared: false, openT: -1 });
  }

  private createFinish() {
    const group = new THREE.Group();
    group.position.set(0, 0, this.finishZ);
    const c = this.cache;

    const pillarMat = c.lambert("#f8fafc");
    for (const sx of [-4.4, 4.4]) {
      const p = new THREE.Mesh(c.box(0.7, 6.2, 0.7), pillarMat);
      p.position.set(sx, 3.1, 0);
      group.add(p);
    }
    const bannerTex = this.track(
      makeCanvasTexture(1024, 192, (ctx, w, h) => {
        const sq = 32;
        for (let y = 0; y < h; y += sq) {
          for (let x = 0; x < w; x += sq) {
            ctx.fillStyle = ((x + y) / sq) % 2 === 0 ? "#111827" : "#f8fafc";
            ctx.fillRect(x, y, sq, sq);
          }
        }
        ctx.fillStyle = "rgba(17,24,39,0.88)";
        ctx.fillRect(w * 0.22, 28, w * 0.56, h - 56);
        ctx.fillStyle = "#fde047";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "900 104px system-ui, sans-serif";
        ctx.fillText("FINISH", w / 2, h / 2 + 4);
      }),
    );
    const bannerGeo = this.track(new THREE.BoxGeometry(9.2, 1.7, 0.4));
    const bannerMat = this.track(new THREE.MeshBasicMaterial({ map: bannerTex }));
    const banner = new THREE.Mesh(bannerGeo, bannerMat);
    banner.position.set(0, 5.7, 0);
    group.add(banner);

    const stripTex = this.track(
      makeCanvasTexture(256, 96, (ctx, w, h) => {
        const sq = 32;
        for (let y = 0; y < h; y += sq) {
          for (let x = 0; x < w; x += sq) {
            ctx.fillStyle = ((x + y) / sq) % 2 === 0 ? "#111827" : "#f8fafc";
            ctx.fillRect(x, y, sq, sq);
          }
        }
      }),
    );
    const stripGeo = this.track(new THREE.PlaneGeometry(8.6, 3.2).rotateX(-Math.PI / 2));
    const stripMat = this.track(
      new THREE.MeshBasicMaterial({ map: stripTex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    );
    const strip = new THREE.Mesh(stripGeo, stripMat);
    strip.position.set(0, 0.19, 0);
    group.add(strip);

    this.runGroup.add(group);
  }

  private generateTrains(N: number) {
    if (N <= 0) return;
    const rng = mulberry32((Date.now() ^ (Math.random() * 0xffffffff)) >>> 0);
    let prevFree = 1;
    const coinSpots: Array<[number, number, number]> = [];
    const shieldSpots: Array<[number, number]> = [];

    // Trains only spawn BEFORE the last gate; the last 180 m to the finish are a clear runway.
    for (let s = 0; s < N; s++) {
      for (let i = 0; i < ROWS_PER_SEGMENT; i++) {
        const rowZ = -(GATE_SPACING * s + ROW_SPACING * (i + 1));

        // always keep one lane completely free, within 1 lane of the previous free lane (fair path)
        const candidates = [0, 1, 2].filter((l) => i === 0 || Math.abs(l - prevFree) <= 1);
        const free = candidates[Math.floor(rng() * candidates.length)];
        prevFree = free;
        // coin trail through the free lane
        for (let c = 0; c < 7; c++) coinSpots.push([LANE_X[free], 1.0, rowZ + 10 - c * 3.3]);
        // occasional Shield power-up just before a row
        if (i === 1 && rng() < 0.45) shieldSpots.push([LANE_X[free], rowZ + 15]);

        for (let lane = 0; lane < 3; lane++) {
          if (lane === free) continue;
          const r = rng();
          if (r < 0.1) continue; // empty
          let kind: TrainKind = "FULL";
          let moving = false;
          if (r < 0.55) kind = "FULL";
          else if (r < 0.8) {
            kind = "FULL";
            moving = true;
          } else kind = "LOW";

          const color = moving
            ? MOVING_COLORS[Math.floor(rng() * MOVING_COLORS.length)]
            : BODY_COLORS[Math.floor(rng() * BODY_COLORS.length)];
          const group = this.createTrain(kind, color);
          const train: Train = {
            group,
            kind,
            x: LANE_X[lane],
            homeZ: rowZ,
            z: rowZ,
            halfLen: (kind === "FULL" ? FULL_LEN : LOW_LEN) / 2,
            height: kind === "FULL" ? FULL_H : LOW_H,
            moving,
            omega: 0.9 + rng() * 0.4,
            phase: rng() * Math.PI * 2,
            removed: false,
          };
          group.position.set(train.x, 0, rowZ);
          this.runGroup.add(group);
          this.trains.push(train);
          // coins floating above low cargo wagons reward a jump
          if (kind === "LOW" && rng() < 0.6) {
            for (let c = 0; c < 4; c++) coinSpots.push([LANE_X[lane], 1.9, rowZ + 3 - c * 2]);
          }
        }
      }
    }

    // bonus coin trails on the clear runway between the last gate and the finish line
    for (let t = 0; t < 5; t++) {
      const lane = Math.floor(rng() * 3);
      for (let c = 0; c < 5; c++) coinSpots.push([LANE_X[lane], 1.0, -(GATE_SPACING * N) - 25 - t * 30 - c * 3]);
    }
    this.buildCollectibles(coinSpots, shieldSpots);
  }

  private buildCollectibles(coinSpots: Array<[number, number, number]>, shieldSpots: Array<[number, number]>) {
    const c = this.cache;
    if (coinSpots.length > 0) {
      const geo = c.geo("coin", () => new THREE.CylinderGeometry(0.34, 0.34, 0.08, 12).rotateX(Math.PI / 2));
      const mesh = new THREE.InstancedMesh(geo, c.lambert("#fbbf24", { emissive: 0x7a5200 }), coinSpots.length);
      mesh.frustumCulled = false;
      const m = new THREE.Matrix4();
      coinSpots.forEach(([x, y, z], i) => {
        this.coins.push({ x, y, z, alive: true });
        m.makeTranslation(x, y, z);
        mesh.setMatrixAt(i, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
      this.runGroup.add(mesh);
      this.coinMesh = mesh;
      this.track({ dispose: () => mesh.dispose() });
    }
    for (const [x, z] of shieldSpots) {
      const g = new THREE.Group();
      g.position.set(x, 1.1, z);
      const gem = new THREE.Mesh(
        c.geo("shield:gem", () => new THREE.OctahedronGeometry(0.5, 0)),
        c.lambert("#38bdf8", { emissive: 0x0b4a6f }),
      );
      const ring = new THREE.Mesh(
        c.geo("shield:ring", () => new THREE.TorusGeometry(0.72, 0.05, 6, 16)),
        c.basic("#e0f2fe"),
      );
      g.add(gem, ring);
      this.runGroup.add(g);
      this.shieldPickups.push({ group: g, x, z, taken: false });
    }
  }

  private advanceGatePointer() {
    while (this.nextGate < this.gates.length && this.gates[this.nextGate].cleared) this.nextGate++;
  }

  /* --------------------------------- input --------------------------------- */

  private canControl(): boolean {
    return this.state === "PLAYING" && !this.crashed && !this.finished;
  }

  private moveLane(dir: -1 | 1) {
    const next = clamp(this.lane + dir, 0, 2);
    if (next !== this.lane) {
      this.lane = next;
      sound.lane();
    }
  }

  private doJump() {
    if (this.py <= 0.001) {
      this.vy = JUMP_VELOCITY;
      this.rollTimer = 0;
      sound.jump();
    }
  }

  private doRoll() {
    if (this.py > 0.05) {
      this.vy = -26; // fast-fall, then roll on landing
      this.queuedRoll = true;
    } else {
      this.rollTimer = ROLL_DURATION;
      sound.roll();
    }
  }

  private handleKey(e: KeyboardEvent) {
    if (!this.canControl()) return;
    const code = e.code;
    const isLeft = code === "ArrowLeft" || code === "KeyA";
    const isRight = code === "ArrowRight" || code === "KeyD";
    const isJump = code === "ArrowUp" || code === "KeyW" || code === "Space";
    const isRoll = code === "ArrowDown" || code === "KeyS";
    if (!(isLeft || isRight || isJump || isRoll)) return;
    e.preventDefault();
    if (e.repeat) return;

    if (isLeft) this.moveLane(-1);
    else if (isRight) this.moveLane(1);
    else if (isJump) this.doJump();
    else this.doRoll();
  }

  /* ------------------------------- simulation ------------------------------ */

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private readonly loop = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const rawDt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;
    const dt = this.state === "PAUSED" ? 0 : rawDt; // manual pause freezes the whole world
    this.time += dt;
    this.update(dt);
    this.renderer.render(this.scene, this.camera);
  };

  private update(dt: number) {
    const st = this.state;

    let mode: PoseMode = "idle";
    if (st === "PLAYING") mode = this.updateRun(dt);
    else if (st === "FINISH") mode = this.updateFinishedRun(dt);
    else if (st === "PAUSED_QUIZ") mode = "idle";
    else if (st === "PAUSED_POLICE") mode = "stumble";
    else if (st === "PAUSED") mode = this.py > 0.05 ? "jump" : this.speed > 1 ? "run" : "idle";

    this.updateGates(dt);
    this.updateCollectibles();
    this.updatePlayerVisual(mode);
    this.updateEnvironment();
    this.updateCamera(dt);

    this.progressTimer += dt;
    if (this.progressTimer > 0.12) {
      this.progressTimer = 0;
      this.cb.onProgress({
        distance: Math.max(0, -this.pz),
        nextGateIndex: this.nextGate,
        totalGates: this.gates.length,
        shield: this.shield,
        speedLevel: this.speedLevel(),
      });
    }
  }

  private updateRun(dt: number): PoseMode {
    if (this.crashed) return "stumble";

    // --- speed (accelerate, smooth stop in front of an uncleared gate) ---
    const runSpeed = this.runSpeed();
    let cap = runSpeed;
    const gate = this.gates[this.nextGate];
    let stopZ = -Infinity;
    if (gate && !gate.cleared) {
      stopZ = gate.z + GATE_STOP_OFFSET;
      const dist = Math.max(0, this.pz - stopZ);
      cap = Math.min(runSpeed, Math.sqrt(2 * GATE_DECEL * dist) + 0.8);
    }
    this.speed = Math.min(this.speed + ACCEL * dt, cap);
    this.pz = Math.max(this.pz - this.speed * dt, stopZ);

    if (gate && !gate.cleared && this.pz <= stopZ + 0.02) {
      this.pz = stopZ;
      this.speed = 0;
      if (this.waitingGate !== gate.index) {
        this.waitingGate = gate.index;
        sound.gateStop();
        this.cb.onGateReached(gate.index);
      }
    }

    // --- lateral / vertical ---
    const tx = LANE_X[this.lane];
    this.px += (tx - this.px) * Math.min(1, dt * 16);
    if (Math.abs(tx - this.px) < 0.002) this.px = tx;

    if (this.py > 0 || this.vy > 0) {
      this.vy -= GRAVITY * dt;
      this.py += this.vy * dt;
      if (this.py <= 0) {
        this.py = 0;
        this.vy = 0;
        if (this.queuedRoll) {
          this.queuedRoll = false;
          this.rollTimer = ROLL_DURATION;
        }
      }
    }
    if (this.rollTimer > 0) this.rollTimer = Math.max(0, this.rollTimer - dt);
    if (this.invuln > 0) this.invuln = Math.max(0, this.invuln - dt);

    // --- trains ---
    for (const t of this.trains) {
      if (t.removed) continue;
      if (t.moving && Math.abs(t.homeZ - this.pz) < 160) {
        t.z = t.homeZ + MOVING_AMPLITUDE * Math.sin(t.omega * this.time + t.phase);
        t.group.position.z = t.z;
      }
    }
    this.collect();
    if (this.invuln <= 0 && this.waitingGate === null) this.checkCollisions();

    // --- finish ---
    if (!this.finished && this.pz <= this.finishZ) {
      this.finished = true;
      this.cb.onFinish();
    }

    if (this.crashed) return "stumble";
    if (this.py > 0.05) return "jump";
    if (this.rollTimer > 0) return "roll";
    if (this.speed < 1) return "idle";
    return "run";
  }

  private updateFinishedRun(dt: number): PoseMode {
    this.speed = Math.max(0, this.speed - 18 * dt);
    this.pz -= this.speed * dt;
    this.px += (0 - this.px) * Math.min(1, dt * 4);
    if (this.py > 0 || this.vy > 0) {
      this.vy -= GRAVITY * dt;
      this.py = Math.max(0, this.py + this.vy * dt);
      if (this.py === 0) this.vy = 0;
    }
    return this.speed > 4 ? "run" : "cheer";
  }

  private checkCollisions() {
    const h = this.rollTimer > 0 ? PLAYER_H_ROLL : PLAYER_H;
    const pMinX = this.px - PLAYER_W / 2;
    const pMaxX = this.px + PLAYER_W / 2;
    const pMinY = this.py + 0.05;
    const pMaxY = this.py + h;
    const pMinZ = this.pz - PLAYER_D / 2;
    const pMaxZ = this.pz + PLAYER_D / 2;

    for (const t of this.trains) {
      if (t.removed) continue;
      if (Math.abs(t.z - this.pz) > t.halfLen + 3) continue;
      const tMinX = t.x - TRAIN_W / 2;
      const tMaxX = t.x + TRAIN_W / 2;
      const tMaxY = t.height;
      const tMinZ = t.z - t.halfLen;
      const tMaxZ = t.z + t.halfLen;
      const hit =
        pMinX < tMaxX && pMaxX > tMinX && pMinY < tMaxY && pMaxY > 0.1 && pMinZ < tMaxZ && pMaxZ > tMinZ;
      if (!hit) continue;

      // Shield power-up: absorbs this collision, destroys the train, no police capture.
      if (this.shield) {
        this.shield = false;
        t.removed = true;
        t.group.visible = false;
        this.invuln = 0.9;
        this.invulnBlink = false;
        sound.shieldBreak();
        return;
      }

      // resolve along the axis of least penetration so the player doesn't clip into the train
      const dz = tMaxZ - pMinZ;
      const dxPos = tMaxX - pMinX;
      const dxNeg = pMaxX - tMinX;
      const m = Math.min(dz, dxPos, dxNeg);
      if (m === dz) this.pz += dz + 0.01;
      else if (m === dxPos) this.px += dxPos + 0.01;
      else this.px -= dxNeg + 0.01;

      this.crashed = true;
      sound.crash();
      this.crashTrain = t;
      this.speed = 0;
      this.vy = 0;
      this.py = 0;
      this.rollTimer = 0;
      this.cb.onTrainCollision(this.nextGate);
      return;
    }
  }

  private speedLevel(): number {
    return Math.floor(this.clearedCount / GATES_PER_SPEED_LEVEL);
  }

  private runSpeed(): number {
    return Math.min(SPEED_MAX, RUN_SPEED + SPEED_STEP * this.speedLevel());
  }

  /** Coins (+10 pts) and Shield pick-ups. */
  private collect() {
    const h = this.rollTimer > 0 ? PLAYER_H_ROLL : PLAYER_H;
    if (this.coinMesh) {
      for (let i = 0; i < this.coins.length; i++) {
        const c = this.coins[i];
        if (!c.alive || Math.abs(c.z - this.pz) > 1.0) continue;
        if (Math.abs(c.x - this.px) > 0.8 || c.y < this.py - 0.1 || c.y > this.py + h + 0.05) continue;
        c.alive = false;
        this.tmpM.makeScale(0, 0, 0);
        this.coinMesh.setMatrixAt(i, this.tmpM);
        this.coinMesh.instanceMatrix.needsUpdate = true;
        sound.coin();
        this.cb.onCoin();
      }
    }
    for (const s of this.shieldPickups) {
      if (s.taken || Math.abs(s.z - this.pz) > 1.3 || Math.abs(s.x - this.px) > 1.0) continue;
      s.taken = true;
      s.group.visible = false;
      this.shield = true;
      sound.shieldPickup();
    }
  }

  private updateCollectibles() {
    const t = this.time;
    if (this.coinMesh) {
      for (let i = 0; i < this.coins.length; i++) {
        const c = this.coins[i];
        if (!c.alive || Math.abs(c.z - this.pz) > 90) continue;
        this.tmpQ.setFromAxisAngle(this.axisY, t * 3 + i * 0.7);
        this.tmpP.set(c.x, c.y + Math.sin(t * 3 + i) * 0.06, c.z);
        this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
        this.coinMesh.setMatrixAt(i, this.tmpM);
      }
      this.coinMesh.instanceMatrix.needsUpdate = true;
    }
    for (const s of this.shieldPickups) {
      if (s.taken) continue;
      s.group.rotation.y = t * 2;
      s.group.position.y = 1.1 + Math.sin(t * 3) * 0.15;
    }
  }

  private updateGates(dt: number) {
    for (const g of this.gates) {
      if (g.openT >= 0 && g.openT < 1) {
        g.openT = Math.min(1, g.openT + dt / 0.4);
        const e = easeOutCubic(g.openT);
        g.barrier.scale.y = Math.max(0.001, 1 - e);
        if (g.openT >= 1) g.barrier.visible = false;
      }
    }
  }

  /* -------------------------------- visuals -------------------------------- */

  private updatePlayerVisual(mode: PoseMode) {
    this.playerGroup.position.set(this.px, this.py, this.pz);
    if (this.rig) {
      const lean = clamp((this.px - LANE_X[this.lane]) * 0.12, -0.25, 0.25);
      poseCharacter(this.rig, mode, this.time, lean);
    }
    this.shadow.position.set(this.px, 0.2, this.pz);
    const s = Math.max(0.35, 1 - this.py * 0.25);
    this.shadow.scale.set(s, 1, s);
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.3 * s;
    // police siren flashes while busted
    const siren = this.state === "PAUSED_POLICE" ? Math.sin(this.time * 14) : 0;
    this.sirenRed.intensity = siren > 0 ? 25 * siren : 0;
    this.sirenBlue.intensity = siren < 0 ? -25 * siren : 0;
    this.sirenRed.position.set(this.px - 1.6, 2.6, this.pz + 1.2);
    this.sirenBlue.position.set(this.px + 1.6, 2.6, this.pz + 1.2);
    // blink while invulnerable
    this.playerGroup.visible =
      !(this.invuln > 0 && this.invulnBlink) || Math.floor(this.time * 14) % 2 === 0;
    this.shieldMesh.visible = this.shield;
    if (this.shield) {
      const pulse = 1 + Math.sin(this.time * 6) * 0.04;
      this.shieldMesh.scale.setScalar(pulse);
      this.shieldMesh.rotation.y = this.time;
    }
  }

  private updateEnvironment() {
    this.followGroup.position.z = this.pz;
    this.trackGroup.position.z = Math.round(this.pz / 2) * 2;

    // recycle buildings
    const span = GameEngine.BUILDINGS_PER_SIDE * GameEngine.BUILDING_STEP;
    for (const b of this.buildings) {
      if (b.mesh.position.z > this.pz + 60) b.mesh.position.z -= span;
      else if (b.mesh.position.z < this.pz - span + 60) b.mesh.position.z += span;
    }
  }

  private updateCamera(dt: number) {
    const toRun = this.state === "HOME" || this.state === "FINISH" ? 0 : 1;
    this.camMix = moveToward(this.camMix, toRun, dt / 1.1);
    const e = easeInOutCubic(this.camMix);
    const arc = Math.sin(Math.PI * e);

    // home / finish pose: in front of the character (3/4 view), looking slightly above
    // so the character sits in the lower half of the screen under the title UI
    const hx = 2.6 + Math.sin(this.time * 0.5) * 0.35;
    const homePos = new THREE.Vector3(hx, 1.9, this.pz - 5.2);
    const homeTarget = new THREE.Vector3(0, 2.3, this.pz);
    // run pose: behind and above
    const runPos = new THREE.Vector3(this.px * 0.6, 5.4, this.pz + 9.5);
    const runTarget = new THREE.Vector3(this.px * 0.7, 1.4, this.pz - 14);

    this.camera.position.lerpVectors(homePos, runPos, e);
    this.camera.position.x += arc * 3.2;
    this.camera.position.y += arc * 0.8;
    const target = new THREE.Vector3().lerpVectors(homeTarget, runTarget, e);
    this.camera.lookAt(target);

    const fov = 48 + (62 - 48) * e;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  React wrapper                                                             */
/* -------------------------------------------------------------------------- */

const GameCanvas = forwardRef<GameCanvasHandle, GameCanvasProps>(function GameCanvas(props, ref) {
  const { gameState, character, questionCount } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const cbRef = useRef<Pick<GameCanvasProps, "onGateReached" | "onTrainCollision" | "onFinish" | "onProgress" | "onCoin">>({});

  useEffect(() => {
    cbRef.current = {
      onGateReached: props.onGateReached,
      onTrainCollision: props.onTrainCollision,
      onFinish: props.onFinish,
      onProgress: props.onProgress,
      onCoin: props.onCoin,
    };
  });

  useImperativeHandle(
    ref,
    () => ({
      clearGate: (i: number) => engineRef.current?.clearGate(i),
      releaseFromPolice: () => engineRef.current?.releaseFromPolice(),
    }),
    [],
  );

  // create / destroy the engine
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    try {
      engineRef.current = new GameEngine(container, {
        onGateReached: (i) => cbRef.current.onGateReached?.(i),
        onTrainCollision: (i) => cbRef.current.onTrainCollision?.(i),
        onFinish: () => cbRef.current.onFinish?.(),
        onProgress: (p) => cbRef.current.onProgress?.(p),
        onCoin: () => cbRef.current.onCoin?.(),
      });
    } catch {
      const msg = document.createElement("div");
      msg.textContent = "Your browser or device does not support WebGL, which Edutrain needs for its 3D world.";
      msg.style.cssText = "padding:24px;color:#0f172a;font:600 16px system-ui,sans-serif;text-align:center";
      container.appendChild(msg);
    }
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setQuestionCount(questionCount);
  }, [questionCount]);

  useEffect(() => {
    engineRef.current?.setCharacter(character);
  }, [character]);

  useEffect(() => {
    engineRef.current?.setState(gameState);
  }, [gameState]);

  return <div ref={containerRef} className="absolute inset-0 overflow-hidden" aria-hidden="true" />;
});

export default GameCanvas;
