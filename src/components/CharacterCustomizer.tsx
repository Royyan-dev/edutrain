"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { ResourceCache, buildCharacter, poseCharacter, type CharacterRig } from "@/components/GameCanvas";
import { DEFAULT_CHARACTER, type CharacterConfig } from "@/types/game";

/* -------------------------------------------------------------------------- */
/*  Live 3D preview (own renderer, drag to rotate 360°)                        */
/* -------------------------------------------------------------------------- */

class CharacterPreview {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
  private readonly cache = new ResourceCache();
  private readonly pivot = new THREE.Group();
  private readonly resizeObserver: ResizeObserver;
  private readonly extraDisposables: Array<{ dispose(): void }> = [];
  private rig: CharacterRig | null = null;
  private configKey = "";
  private raf = 0;
  private disposed = false;
  private time = 0;
  private last = 0;
  private yaw = 0;
  private dragging = false;
  private lastX = 0;
  private lastInteraction = -10;

  private readonly onDown = (e: PointerEvent) => {
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastInteraction = this.time;
    try {
      this.container.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };
  private readonly onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    this.yaw += (e.clientX - this.lastX) * 0.012;
    this.lastX = e.clientX;
    this.lastInteraction = this.time;
  };
  private readonly onUp = () => {
    this.dragging = false;
    this.lastInteraction = this.time;
  };

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    const el = this.renderer.domElement;
    el.style.cssText = "width:100%;height:100%;display:block;touch-action:none;cursor:grab";
    container.appendChild(el);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a96a3, 2.3));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.8);
    sun.position.set(3, 5, 4);
    this.scene.add(sun);

    // pedestal
    const padGeo = new THREE.CylinderGeometry(1.15, 1.25, 0.12, 28);
    const padMat = new THREE.MeshLambertMaterial({ color: 0x4338ca, flatShading: true });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.y = -0.06;
    const ringGeo = new THREE.TorusGeometry(1.2, 0.04, 6, 36).rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.01;
    this.scene.add(pad, ring);
    this.extraDisposables.push(padGeo, padMat, ringGeo, ringMat);

    this.scene.add(this.pivot);
    this.camera.position.set(0, 1.25, 5.4);
    this.camera.lookAt(0, 0.98, 0);

    container.addEventListener("pointerdown", this.onDown);
    container.addEventListener("pointermove", this.onMove);
    container.addEventListener("pointerup", this.onUp);
    container.addEventListener("pointercancel", this.onUp);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  setConfig(cfg: CharacterConfig) {
    const key = JSON.stringify(cfg);
    if (key === this.configKey) return;
    this.configKey = key;
    if (this.rig) {
      this.pivot.remove(this.rig.root);
      this.rig.materials.forEach((m) => m.dispose());
    }
    this.rig = buildCharacter(cfg, this.cache);
    this.pivot.add(this.rig.root);
  }

  /** Nudge rotation (used by the ◀ ▶ buttons). */
  rotateBy(radians: number) {
    this.yaw += radians;
    this.lastInteraction = this.time;
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // keep the whole character in view on tall and wide containers
    this.camera.fov = w / h < 0.8 ? 40 : 32;
    this.camera.updateProjectionMatrix();
  }

  private readonly loop = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.time += dt;
    if (!this.dragging && this.time - this.lastInteraction > 2.5) this.yaw += dt * 0.6; // gentle auto-spin
    // the character faces -Z by default, so +PI turns the face toward the camera
    this.pivot.rotation.y = Math.PI + this.yaw;
    if (this.rig) poseCharacter(this.rig, "idle", this.time, 0);
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.container.removeEventListener("pointerdown", this.onDown);
    this.container.removeEventListener("pointermove", this.onMove);
    this.container.removeEventListener("pointerup", this.onUp);
    this.container.removeEventListener("pointercancel", this.onUp);
    if (this.rig) this.rig.materials.forEach((m) => m.dispose());
    this.extraDisposables.forEach((d) => d.dispose());
    this.cache.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

/* -------------------------------------------------------------------------- */
/*  Presets                                                                   */
/* -------------------------------------------------------------------------- */

const SKIN_TONES = ["#fde0c8", "#f5c9a0", "#e0ac69", "#c68642", "#8d5524", "#5c3a21"];
const HAIR_COLORS = ["#1a1a1a", "#2b1b12", "#6b3e26", "#b5651d", "#e6c068", "#d1d5db", "#ef4444", "#8b5cf6", "#3b82f6", "#ec4899"];
const TOP_COLORS = ["#ef4444", "#f97316", "#facc15", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#f8fafc", "#1f2937"];
const BOTTOM_COLORS = ["#2563eb", "#1e3a8a", "#1f2937", "#475569", "#78350f", "#16a34a", "#7c3aed", "#f8fafc"];
const SHOE_COLORS = ["#f8fafc", "#111827", "#ef4444", "#facc15", "#22c55e", "#3b82f6", "#f97316", "#ec4899"];

const HAIR_STYLES: Array<{ id: CharacterConfig["hairStyle"]; label: string }> = [
  { id: "short", label: "Short" },
  { id: "spiky", label: "Spiky" },
  { id: "ponytail", label: "Ponytail" },
  { id: "bob", label: "Bob" },
];
const ACCESSORIES: Array<{ id: CharacterConfig["accessory"]; label: string }> = [
  { id: "none", label: "None" },
  { id: "cap", label: "Cap" },
  { id: "headset", label: "Headset" },
];

/* -------------------------------------------------------------------------- */
/*  UI                                                                        */
/* -------------------------------------------------------------------------- */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
      <h3 className="mb-2 text-xs font-black tracking-widest text-sky-300">{title}</h3>
      {children}
    </section>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-2">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={
            "flex-1 rounded-xl px-2 py-2 text-sm font-black transition " +
            (value === o.id
              ? "bg-[linear-gradient(to_bottom,#fde047,#f59e0b)] text-[#3b2200] shadow-[0_3px_0_#b45309]"
              : "bg-white/10 text-white ring-1 ring-white/20 hover:bg-white/20")
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Swatches({
  colors,
  value,
  onChange,
  label,
}: {
  colors: string[];
  value: string;
  onChange: (c: string) => void;
  label: string;
}) {
  const isPreset = colors.some((c) => c.toLowerCase() === value.toLowerCase());
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      {colors.map((c) => {
        const on = c.toLowerCase() === value.toLowerCase();
        return (
          <button
            key={c}
            type="button"
            aria-label={`${label} ${c}`}
            aria-pressed={on}
            onClick={() => onChange(c)}
            style={{ backgroundColor: c }}
            className={
              "h-9 w-9 rounded-full transition " +
              (on ? "ring-4 ring-yellow-300 scale-110" : "ring-2 ring-white/40 hover:scale-105")
            }
          />
        );
      })}
      <label
        className={
          "relative flex h-9 cursor-pointer items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-black ring-2 " +
          (!isPreset ? "ring-yellow-300" : "ring-white/30")
        }
      >
        <span
          aria-hidden="true"
          className="h-4 w-4 rounded-full ring-1 ring-white/60"
          style={{ backgroundColor: value }}
        />
        CUSTOM
        <input
          type="color"
          value={value}
          aria-label={`${label} custom color`}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </label>
    </div>
  );
}

interface CharacterCustomizerProps {
  initial: CharacterConfig;
  /** Persist + apply. The parent writes localStorage and updates the live character. */
  onSave: (config: CharacterConfig) => void;
  onClose: () => void;
}

export default function CharacterCustomizer({ initial, onSave, onClose }: CharacterCustomizerProps) {
  const [cfg, setCfg] = useState<CharacterConfig>(initial);
  const hostRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<CharacterPreview | null>(null);
  const cfgRef = useRef(cfg);

  useEffect(() => {
    cfgRef.current = cfg;
    previewRef.current?.setConfig(cfg);
  }, [cfg]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    try {
      const preview = new CharacterPreview(host);
      preview.setConfig(cfgRef.current);
      previewRef.current = preview;
    } catch {
      const msg = document.createElement("div");
      msg.textContent = "3D preview needs WebGL, which is not available here. You can still change the options.";
      msg.style.cssText = "padding:16px;font:600 14px system-ui,sans-serif;text-align:center;color:#e0e7ff";
      host.appendChild(msg);
    }
    return () => {
      previewRef.current?.dispose();
      previewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = <K extends keyof CharacterConfig>(key: K, value: CharacterConfig[K]) =>
    setCfg((c) => ({ ...c, [key]: value }));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Character customizer"
      className="pointer-events-auto absolute inset-0 z-30 flex flex-col bg-[radial-gradient(ellipse_at_top,#4338ca,#1e1b4b_70%)] text-white"
    >
      {/* header */}
      <div className="flex items-center justify-between px-4 pb-2 pt-3 sm:px-6">
        <h2 className="text-2xl font-black italic text-yellow-300 sm:text-3xl">CHARACTER</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close without saving"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-xl font-black ring-2 ring-white/30 hover:bg-white/25"
        >
          ✕
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(190px,38%)_1fr] md:grid-cols-2 md:grid-rows-1">
        {/* preview */}
        <div className="relative min-h-0">
          <div ref={hostRef} className="absolute inset-0" />
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex items-center justify-center gap-3">
            <button
              type="button"
              aria-label="Rotate left"
              onClick={() => previewRef.current?.rotateBy(-Math.PI / 4)}
              className="pointer-events-auto h-10 w-10 rounded-full bg-black/35 text-lg font-black ring-2 ring-white/30 hover:bg-black/50"
            >
              ◀
            </button>
            <span className="rounded-full bg-black/35 px-3 py-1 text-[11px] font-extrabold tracking-widest text-sky-200">
              DRAG TO ROTATE
            </span>
            <button
              type="button"
              aria-label="Rotate right"
              onClick={() => previewRef.current?.rotateBy(Math.PI / 4)}
              className="pointer-events-auto h-10 w-10 rounded-full bg-black/35 text-lg font-black ring-2 ring-white/30 hover:bg-black/50"
            >
              ▶
            </button>
          </div>
        </div>

        {/* controls */}
        <div className="min-h-0 space-y-3 overflow-y-auto px-4 pb-4 pt-1 sm:px-6">
          <Section title="GENDER">
            <Segmented
              label="Gender"
              value={cfg.gender}
              onChange={(v) => set("gender", v)}
              options={[
                { id: "male", label: "Male" },
                { id: "female", label: "Female" },
              ]}
            />
          </Section>
          <Section title="SKIN TONE">
            <Swatches label="Skin tone" colors={SKIN_TONES} value={cfg.skinColor} onChange={(c) => set("skinColor", c)} />
          </Section>
          <Section title="HAIR STYLE">
            <Segmented label="Hair style" value={cfg.hairStyle} onChange={(v) => set("hairStyle", v)} options={HAIR_STYLES} />
          </Section>
          <Section title="HAIR COLOR">
            <Swatches label="Hair color" colors={HAIR_COLORS} value={cfg.hairColor} onChange={(c) => set("hairColor", c)} />
          </Section>
          <Section title="TOP">
            <Swatches label="Top color" colors={TOP_COLORS} value={cfg.topColor} onChange={(c) => set("topColor", c)} />
          </Section>
          <Section title="BOTTOM">
            <Swatches label="Bottom color" colors={BOTTOM_COLORS} value={cfg.bottomColor} onChange={(c) => set("bottomColor", c)} />
          </Section>
          <Section title="SHOES">
            <Swatches label="Shoe color" colors={SHOE_COLORS} value={cfg.shoeColor} onChange={(c) => set("shoeColor", c)} />
          </Section>
          <Section title="HEAD ACCESSORY">
            <Segmented label="Head accessory" value={cfg.accessory} onChange={(v) => set("accessory", v)} options={ACCESSORIES} />
          </Section>
        </div>
      </div>

      {/* footer */}
      <div className="grid grid-cols-[auto_1fr] gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-6">
        <button
          type="button"
          onClick={() => setCfg(DEFAULT_CHARACTER)}
          className="rounded-2xl bg-white/15 px-5 py-3 text-sm font-black ring-2 ring-white/30 hover:bg-white/25 active:translate-y-0.5"
        >
          RESET
        </button>
        <button
          type="button"
          onClick={() => onSave(cfg)}
          className="rounded-2xl bg-[linear-gradient(to_bottom,#4ade80,#16a34a)] py-3 text-lg font-black shadow-[0_4px_0_#14532d] transition active:translate-y-0.5 active:shadow-[0_1px_0_#14532d]"
        >
          SAVE &amp; BACK
        </button>
      </div>
    </div>
  );
}
