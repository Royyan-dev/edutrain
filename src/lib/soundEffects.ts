// Procedural Web Audio SFX for Edutrain. No audio files: every sound is synthesized.
// Safe to import anywhere: the AudioContext is created lazily in the browser only.

type OscType = OscillatorType;

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenTimer: number | null = null;
  private sirenWanted = false;

  /** Must be called from a user gesture at least once (browsers block audio before that). */
  unlock() {
    const ctx = this.ensure();
    if (ctx && ctx.state === "suspended") void ctx.resume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 0.5, this.ctx.currentTime, 0.02);
    }
    if (m) this.haltSiren();
    else if (this.sirenWanted) this.startSiren();
  }

  isMuted() {
    return this.muted;
  }

  private ensure(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private ready(): { ctx: AudioContext; out: GainNode } | null {
    if (this.muted) return null;
    const ctx = this.ensure();
    if (!ctx || !this.master) return null;
    if (ctx.state === "suspended") void ctx.resume();
    return { ctx, out: this.master };
  }

  private tone(
    freq: number,
    dur: number,
    type: OscType = "square",
    vol = 0.2,
    opts: { slideTo?: number; delay?: number } = {},
  ) {
    const r = this.ready();
    if (!r) return;
    const { ctx, out } = r;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.slideTo), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  private noise(dur: number, vol = 0.2, filterFreq = 1200, delay = 0) {
    const r = this.ready();
    if (!r) return;
    const { ctx, out } = r;
    if (!this.noiseBuffer) {
      const len = ctx.sampleRate;
      this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = filterFreq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(g).connect(out);
    src.start(t0);
    src.stop(t0 + dur + 0.05);
  }

  /* ---------------------------------- gameplay ---------------------------------- */
  jump() {
    this.tone(260, 0.16, "square", 0.12, { slideTo: 620 });
  }
  lane() {
    this.tone(440, 0.07, "triangle", 0.1, { slideTo: 300 });
  }
  roll() {
    this.noise(0.18, 0.12, 700);
  }
  coin() {
    this.tone(988, 0.07, "square", 0.1);
    this.tone(1319, 0.14, "square", 0.1, { delay: 0.07 });
  }
  shieldPickup() {
    [440, 660, 880].forEach((f, i) => this.tone(f, 0.12, "triangle", 0.16, { delay: i * 0.07 }));
  }
  shieldBreak() {
    this.noise(0.3, 0.3, 1800);
    this.tone(600, 0.3, "sawtooth", 0.14, { slideTo: 120 });
  }
  crash() {
    this.noise(0.4, 0.35, 500);
    this.tone(220, 0.4, "sawtooth", 0.2, { slideTo: 50 });
  }
  gateStop() {
    this.tone(180, 0.12, "square", 0.12, { slideTo: 120 });
  }
  gateOpen() {
    this.tone(300, 0.35, "triangle", 0.16, { slideTo: 900 });
  }
  speedUp() {
    this.tone(500, 0.25, "sawtooth", 0.08, { slideTo: 1000 });
  }

  /* ------------------------------------ quiz ------------------------------------ */
  correct() {
    [523, 659, 784].forEach((f, i) => this.tone(f, 0.22, "sine", 0.22, { delay: i * 0.09 }));
  }
  wrong() {
    this.tone(220, 0.28, "sawtooth", 0.16, { slideTo: 140 });
    this.tone(207, 0.28, "sawtooth", 0.12, { slideTo: 130, delay: 0.02 });
  }
  pass() {
    this.tone(330, 0.12, "triangle", 0.15);
    this.tone(247, 0.2, "triangle", 0.15, { delay: 0.1 });
  }
  finish() {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.25, "triangle", 0.2, { delay: i * 0.12 }));
    this.tone(1047, 0.6, "sine", 0.18, { delay: 0.5 });
  }
  click() {
    this.tone(700, 0.05, "square", 0.07);
  }

  /* ------------------------------------ siren ----------------------------------- */
  startSiren() {
    this.sirenWanted = true;
    if (this.sirenOsc) return;
    const r = this.ready();
    if (!r) return;
    const { ctx, out } = r;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = 660;
    g.gain.value = 0.0001;
    g.gain.setTargetAtTime(0.12, ctx.currentTime, 0.05);
    osc.connect(g).connect(out);
    osc.start();
    this.sirenOsc = osc;
    this.sirenGain = g;
    let hi = false;
    this.sirenTimer = window.setInterval(() => {
      hi = !hi;
      osc.frequency.setTargetAtTime(hi ? 920 : 660, ctx.currentTime, 0.04);
    }, 420);
  }

  stopSiren() {
    this.sirenWanted = false;
    this.haltSiren();
  }

  private haltSiren() {
    if (this.sirenTimer !== null) {
      window.clearInterval(this.sirenTimer);
      this.sirenTimer = null;
    }
    if (this.sirenOsc && this.sirenGain && this.ctx) {
      const osc = this.sirenOsc;
      this.sirenGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
      try {
        osc.stop(this.ctx.currentTime + 0.2);
      } catch {
        /* already stopped */
      }
    }
    this.sirenOsc = null;
    this.sirenGain = null;
  }
}

export const sound = new SoundEngine();
