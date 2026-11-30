/**
 * Pure DSP: no DOM, no Web Audio. Runs inside the AudioWorklet (every sample)
 * and in unit tests. All timestamps are sample frames of the AudioContext clock.
 */

/** RBJ-cookbook biquad, transposed direct form II. */
export class Biquad {
  private z1 = 0;
  private z2 = 0;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(b0: number, b1: number, b2: number, a1: number, a2: number) {
    this.b0 = b0;
    this.b1 = b1;
    this.b2 = b2;
    this.a1 = a1;
    this.a2 = a2;
  }

  static highpass(fs: number, f: number, q = Math.SQRT1_2): Biquad {
    const w = (2 * Math.PI * f) / fs;
    const c = Math.cos(w);
    const al = Math.sin(w) / (2 * q);
    const a0 = 1 + al;
    return new Biquad((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0);
  }

  /** Band-pass with 0 dB peak gain. */
  static bandpass(fs: number, f: number, q: number): Biquad {
    const w = (2 * Math.PI * f) / fs;
    const c = Math.cos(w);
    const al = Math.sin(w) / (2 * q);
    const a0 = 1 + al;
    return new Biquad(al / a0, 0, -al / a0, (-2 * c) / a0, (1 - al) / a0);
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

export interface DetectorConfig {
  /** Trigger when the level exceeds ratio × running noise floor ... */
  ratio: number;
  /** ... and also exceeds this absolute level (linear, 1.0 = full scale). */
  absMin: number;
  /** Minimum gap between two onsets. */
  refractoryMs: number;
}

/** A sudden jump in level: a candidate shot (or the beep's own onset). */
export interface TransientEvent {
  type: 'transient';
  frame: number;
  /** Peak |x| during the first ~21 ms after the onset. */
  peak: number;
  floor: number;
  /** Share of attack energy inside the beep band. ~1 = the beep, ~0 = broadband (a shot). */
  tonalRatio: number;
  /** High-passed audio: SNIPPET_PRE samples before the onset, the rest after (≈85 ms total). */
  snippet: Float32Array;
}

/** A sustained tone at the beep frequency: the start beep as the mic heard it. */
export interface ToneEvent {
  type: 'tone';
  frame: number;
  level: number;
}

export type DetectorEvent = TransientEvent | ToneEvent;

export const SNIPPET_LEN = 4096;
export const SNIPPET_PRE = 128;
const ATTACK_LEN = 1024;
const RING = 8192; // power of two, > SNIPPET_LEN
const HIGHPASS_HZ = 250;
const TONE_Q = 8;
const TONE_RATIO = 6;
const TONE_MIN_LEVEL = 0.001;
const TONE_MIN_MS = 15;
/** An onset must jump this many times above the level of the last ~15 ms. */
const RISE = 4;
/** A sustained run must keep > 50% of its energy in the beep band to count as the beep. */
const TONAL_SHARE = 0.5;
/**
 * A transient is "the beep" only if ≥ 80% of its attack energy is in the beep band.
 * Speaker distortion (harmonics) stays under this; a shot on top of the beep pushes it over.
 */
export const TONAL_CAPTURE_SHARE = 0.8;

export class ShotDetector {
  readonly sampleRate: number;
  /** Running mean |x| of the high-passed signal (noise floor). */
  floor = 1e-5;
  /** Peak |x| since the host last read and reset it (level meter). */
  recentPeak = 0;

  private cfg: DetectorConfig = { ratio: 10, absMin: 0.05, refractoryMs: 50 };
  private readonly hp: Biquad;
  private readonly bp: Biquad;
  private readonly kSlow: number;
  private readonly kEnv: number;
  private readonly kWarm: number;
  private readonly kRecent: number;
  private readonly warmFrames: number;
  private readonly toneMinFrames: number;
  private warm = 0;

  private readonly ringH = new Float32Array(RING);
  private readonly ringB = new Float32Array(RING);
  private recent = 0;
  private refractoryUntil = -Infinity;
  private pending: Array<{ onset: number; floor: number; checked: boolean }> = [];
  private readonly earlyFrames: number;

  private bandFloor = 1e-5;
  private env = 0;
  private toneRun = false;
  private toneStart = 0;
  private toneLen = 0;
  private toneEH = 0;
  private toneEB = 0;
  private toneDone = false;

  constructor(sampleRate: number, beepHz: number) {
    this.sampleRate = sampleRate;
    this.hp = Biquad.highpass(sampleRate, HIGHPASS_HZ);
    this.bp = Biquad.bandpass(sampleRate, beepHz, TONE_Q);
    this.kSlow = 1 - Math.exp(-1 / (0.3 * sampleRate));
    this.kEnv = 1 - Math.exp(-1 / (0.002 * sampleRate));
    this.kWarm = 1 - Math.exp(-1 / (0.02 * sampleRate));
    this.kRecent = 1 - Math.exp(-1 / (0.015 * sampleRate));
    this.warmFrames = Math.round(0.25 * sampleRate);
    this.toneMinFrames = Math.round((TONE_MIN_MS / 1000) * sampleRate);
    this.earlyFrames = Math.round(0.005 * sampleRate);
  }

  /** Tonal share of the first `len` samples after an onset (read back from the rings). */
  private tonalShare(onset: number, len: number): number {
    let eH = 0;
    let eB = 0;
    for (let k = 0; k < len; k++) {
      const idx = (onset + k) & (RING - 1);
      eH += this.ringH[idx] * this.ringH[idx];
      eB += this.ringB[idx] * this.ringB[idx];
    }
    return eB / Math.max(eH, 1e-20);
  }

  setConfig(c: Partial<DetectorConfig>): void {
    this.cfg = { ...this.cfg, ...c };
  }

  private emitCapture(p: { onset: number; floor: number }, emit: (e: DetectorEvent) => void): void {
    const snippet = new Float32Array(SNIPPET_LEN);
    const start = p.onset - SNIPPET_PRE;
    let eH = 0;
    let eB = 0;
    let peak = 0;
    for (let k = 0; k < SNIPPET_LEN; k++) {
      const idx = (start + k) & (RING - 1);
      const v = this.ringH[idx];
      snippet[k] = v;
      if (k >= SNIPPET_PRE && k < SNIPPET_PRE + ATTACK_LEN) {
        const w = this.ringB[idx];
        eH += v * v;
        eB += w * w;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
    }
    emit({ type: 'transient', frame: p.onset, peak, floor: p.floor, tonalRatio: eB / Math.max(eH, 1e-20), snippet });
  }

  processBlock(input: Float32Array, startFrame: number, emit: (e: DetectorEvent) => void): void {
    for (let i = 0; i < input.length; i++) {
      const frame = startFrame + i;
      const warming = this.warm < this.warmFrames;
      const h = this.hp.process(input[i]);
      const b = this.bp.process(h);
      const a = Math.abs(h);
      const ri = frame & (RING - 1);
      this.ringH[ri] = h;
      this.ringB[ri] = b;
      if (a > this.recentPeak) this.recentPeak = a;

      // Beep detector: sustained, narrow-band energy at the beep frequency.
      const ab = Math.abs(b);
      this.env += (ab - this.env) * this.kEnv;
      const toneThr = Math.max(TONE_RATIO * this.bandFloor, TONE_MIN_LEVEL);
      if (this.env > toneThr) {
        if (!this.toneRun) {
          this.toneRun = true;
          this.toneStart = frame;
          this.toneLen = 0;
          this.toneEH = 0;
          this.toneEB = 0;
          this.toneDone = false;
        }
        this.toneLen++;
        this.toneEH += h * h;
        this.toneEB += b * b;
        if (!this.toneDone && this.toneLen >= this.toneMinFrames) {
          this.toneDone = true;
          // A shot also leaks into the band, but only a tone keeps most of its energy there.
          if (this.toneEB / Math.max(this.toneEH, 1e-20) > TONAL_SHARE) {
            emit({ type: 'tone', frame: this.toneStart, level: this.env });
          }
        }
      } else if (this.env < toneThr * 0.5) {
        this.toneRun = false;
      }
      if (!this.toneRun) this.bandFloor += (ab - this.bandFloor) * (warming ? this.kWarm : this.kSlow);

      // 5 ms after an onset: if it was beep-shaped (the beep starting/ending, filter ringing),
      // cancel its lock-out at once so a real shot right after it is caught on time.
      for (const p of this.pending) {
        if (!p.checked && frame >= p.onset + this.earlyFrames) {
          p.checked = true;
          const lockedBy = p.onset + Math.round((this.cfg.refractoryMs / 1000) * this.sampleRate);
          if (this.refractoryUntil === lockedBy && this.tonalShare(p.onset, this.earlyFrames) > TONAL_CAPTURE_SHARE)
            this.refractoryUntil = frame;
        }
      }

      // Hand finished captures (onset + ~85 ms of audio) to the host.
      while (this.pending.length > 0 && frame >= this.pending[0].onset - SNIPPET_PRE + SNIPPET_LEN - 1) {
        this.emitCapture(this.pending.shift()!, emit);
      }

      // Transient detector. While a tone is sounding, listen through a notch (h − b)
      // so a shot fired during the beep is still caught.
      const d = this.toneRun ? Math.abs(h - b) : a;
      if (warming) {
        this.warm++;
        this.floor += (d - this.floor) * this.kWarm;
        this.recent = this.floor;
        continue;
      }
      const thr = Math.max(this.cfg.ratio * this.floor, this.cfg.absMin);
      // Onset = loud AND a sudden jump over the last ~15 ms. A decaying tail never re-triggers,
      // but a shot right after a cocking click does.
      if (d > thr && d > RISE * this.recent && frame >= this.refractoryUntil) {
        this.pending.push({ onset: frame, floor: this.floor, checked: false });
        this.refractoryUntil = frame + Math.round((this.cfg.refractoryMs / 1000) * this.sampleRate);
      }
      // Capped update: loud events barely move the floor, real ambient changes still do.
      if (d <= thr) this.floor += (Math.min(d, 3 * this.floor + 1e-5) - this.floor) * this.kSlow;
      this.recent += (d - this.recent) * this.kRecent;
    }
  }
}

/** In-place iterative radix-2 FFT. Length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const p = i + k;
        const q = p + half;
        const br = re[q] * cr - im[q] * ci;
        const bi = re[q] * ci + im[q] * cr;
        re[q] = re[p] - br;
        im[q] = im[p] - bi;
        re[p] += br;
        im[p] += bi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

export const toDb = (x: number): number => 20 * Math.log10(Math.max(x, 1e-9));
