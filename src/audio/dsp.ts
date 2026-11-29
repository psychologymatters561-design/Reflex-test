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
  /** Trigger when |x| exceeds ratio × running noise floor ... */
  ratio: number;
  /** ... and also exceeds this absolute level (linear, 1.0 = full scale). */
  absMin: number;
  /** Ignore new onsets for this long after one (echo / reverb rejection). */
  refractoryMs: number;
}

/** A sharp rise in level: candidate shot (or the beep's own onset). */
export interface TransientEvent {
  type: 'transient';
  frame: number;
  peak: number;
  floor: number;
  /** Share of energy inside the beep band. ~1 = the beep, ~0 = broadband (a shot). */
  tonalRatio: number;
  /** High-passed audio starting at the onset, for fingerprinting. */
  snippet: Float32Array;
}

/** A sustained tone at the beep frequency: the start beep as the mic heard it. */
export interface ToneEvent {
  type: 'tone';
  frame: number;
  level: number;
}

export type DetectorEvent = TransientEvent | ToneEvent;

export const SNIPPET_LEN = 1024;
const HIGHPASS_HZ = 250;
const TONE_Q = 8;
const TONE_RATIO = 6;
const TONE_MIN_LEVEL = 0.001;
const TONE_MIN_MS = 15;
/** A sustained run must keep > 50% of its energy in the beep band to count as the beep. */
const TONAL_SHARE = 0.5;
/**
 * A 21 ms transient capture is "the beep" only if ≥ 80% of its energy is in the beep band.
 * Speaker distortion (harmonics) stays under this; a shot on top of the beep pushes it over.
 */
export const TONAL_CAPTURE_SHARE = 0.8;

export class ShotDetector {
  readonly sampleRate: number;
  /** Running mean |x| of the high-passed signal (noise floor). */
  floor = 1e-5;
  /** Peak |x| since the host last read and reset it (level meter). */
  recentPeak = 0;

  private cfg: DetectorConfig = { ratio: 10, absMin: 0.05, refractoryMs: 100 };
  private readonly hp: Biquad;
  private readonly bp: Biquad;
  private readonly kSlow: number;
  private readonly kEnv: number;
  private readonly kWarm: number;
  private readonly warmFrames: number;
  private readonly toneMinFrames: number;
  private warm = 0;

  private capturing = false;
  private onset = 0;
  private idx = 0;
  private peak = 0;
  private eH = 0;
  private eB = 0;
  private onsetFloor = 0;
  private snippet = new Float32Array(SNIPPET_LEN);
  private refractoryUntil = -Infinity;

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
    this.warmFrames = Math.round(0.25 * sampleRate);
    this.toneMinFrames = Math.round((TONE_MIN_MS / 1000) * sampleRate);
  }

  setConfig(c: Partial<DetectorConfig>): void {
    this.cfg = { ...this.cfg, ...c };
  }

  processBlock(input: Float32Array, startFrame: number, emit: (e: DetectorEvent) => void): void {
    for (let i = 0; i < input.length; i++) {
      const frame = startFrame + i;
      const warming = this.warm < this.warmFrames;
      const h = this.hp.process(input[i]);
      const b = this.bp.process(h);
      const a = Math.abs(h);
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

      // Transient detector: sample-accurate onset of a sharp level jump.
      // While a tone is sounding, listen through a notch (h − b) so a shot
      // fired during the beep is still caught.
      const d = this.toneRun ? Math.abs(h - b) : a;
      if (this.capturing) {
        this.snippet[this.idx++] = h;
        if (a > this.peak) this.peak = a;
        this.eH += h * h;
        this.eB += b * b;
        if (this.idx >= SNIPPET_LEN) {
          this.capturing = false;
          const tonalRatio = this.eB / Math.max(this.eH, 1e-20);
          // The beep is not an echo source: release the lock-out at once.
          if (tonalRatio > TONAL_CAPTURE_SHARE) this.refractoryUntil = frame;
          emit({ type: 'transient', frame: this.onset, peak: this.peak, floor: this.onsetFloor, tonalRatio, snippet: this.snippet });
          this.snippet = new Float32Array(SNIPPET_LEN);
        }
        continue;
      }
      if (warming) {
        this.warm++;
        this.floor += (d - this.floor) * this.kWarm;
        continue;
      }
      const thr = Math.max(this.cfg.ratio * this.floor, this.cfg.absMin);
      if (d > thr && frame >= this.refractoryUntil) {
        this.capturing = true;
        this.onset = frame;
        this.onsetFloor = this.floor;
        this.refractoryUntil = frame + Math.round((this.cfg.refractoryMs / 1000) * this.sampleRate);
        this.snippet[0] = h;
        this.idx = 1;
        this.peak = a;
        this.eH = h * h;
        this.eB = b * b;
        continue;
      }
      // Capped update: a shot or its echoes barely move the floor, real ambient changes still do.
      this.floor += (Math.min(d, 3 * this.floor + 1e-5) - this.floor) * this.kSlow;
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

/** Half-octave band edges from 250 Hz up to 16 kHz (or Nyquist). */
export function bandEdges(fs: number): number[] {
  const top = Math.min(16000, fs / 2);
  const edges: number[] = [];
  for (let i = 0; ; i++) {
    const f = 250 * 2 ** (i / 2);
    if (f > top * 1.0001) break;
    edges.push(f);
  }
  return edges;
}

/**
 * Spectral fingerprint of a transient: log energy per half-octave band,
 * mean-removed so it describes the *shape* of the sound, not its loudness.
 */
export function bandFeatures(snippet: Float32Array, fs: number): number[] {
  const n = snippet.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = snippet[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft(re, im);
  const edges = bandEdges(fs);
  const bands = new Array<number>(edges.length - 1).fill(0);
  for (let k = 1; k < n / 2; k++) {
    const f = (k * fs) / n;
    const p = re[k] * re[k] + im[k] * im[k];
    for (let b = 0; b < bands.length; b++) {
      if (f >= edges[b] && f < edges[b + 1]) {
        bands[b] += p;
        break;
      }
    }
  }
  const logs = bands.map((p) => Math.log10(p + 1e-12));
  const mean = logs.reduce((s, v) => s + v, 0) / logs.length;
  return logs.map((v) => v - mean);
}

/** Pearson correlation of two fingerprints, in [-1, 1]. */
export function similarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export function meanVector(vs: number[][]): number[] {
  if (vs.length === 0) return [];
  return vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0) / vs.length);
}

export const toDb = (x: number): number => 20 * Math.log10(Math.max(x, 1e-9));
