/**
 * Sound recognition: is this transient YOUR shot, or cocking / handling / music?
 *
 * Each sound becomes three features:
 *  - spec:   spectral shape (1/3-octave log energies, level removed, dB), Welch-averaged
 *  - env:    loudness envelope over 80 ms in 4 ms frames (dB relative to its own peak).
 *            A shot is one sharp burst with a decay; cocking is click-clack; music is sustained.
 *  - peakDb: how loud it reached the mic. At a fixed distance your shots hit a consistent level.
 *
 * The model keeps every calibration shot and every recorded non-shot as templates
 * (nearest-neighbour), and picks its threshold from how well the two groups separate.
 */
import { fft, SNIPPET_PRE } from './dsp';

export interface SoundFeatures {
  spec: number[];
  env: number[];
  peakDb: number;
}

export type MatchQuality = 'excellent' | 'good' | 'weak' | 'untested';

export interface SoundModel {
  shots: SoundFeatures[];
  others: SoundFeatures[];
  /** Score (0–100) a sound needs to count as a shot. */
  threshold: number;
  /** Lowest score of a calibration shot against the other shots. */
  looMin: number;
  /** Highest score of a recorded non-shot against the shots (null if none recorded). */
  otherMax: number | null;
  quality: MatchQuality;
}

export interface Verdict {
  isShot: boolean;
  shotScore: number;
  otherScore: number;
}

const FFT_N = 1024;
const WELCH_HOP = 512;
const WELCH_FRAMES = 4;
const ENV_FRAMES = 20;
const ENV_FRAME_SEC = 0.004;
const ENV_FLOOR_DB = -50;
/** A shot must beat its closest non-shot template by this many points. */
const OTHER_MARGIN = 3;

export function thirdOctaveEdges(fs: number): number[] {
  const top = Math.min(16000, fs / 2);
  const edges: number[] = [];
  for (let i = 0; ; i++) {
    const f = 250 * 2 ** (i / 3);
    if (f > top * 1.0001) break;
    edges.push(f);
  }
  return edges;
}

export function extractFeatures(snippet: Float32Array, fs: number, pre = SNIPPET_PRE): SoundFeatures {
  const edges = thirdOctaveEdges(fs);
  const power = new Float64Array(FFT_N / 2);
  const re = new Float64Array(FFT_N);
  const im = new Float64Array(FFT_N);
  for (let w = 0; w < WELCH_FRAMES; w++) {
    const off = pre + w * WELCH_HOP;
    for (let i = 0; i < FFT_N; i++) {
      re[i] = (snippet[off + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_N - 1)));
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 1; k < FFT_N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
  }
  const bands = new Array<number>(edges.length - 1).fill(0);
  for (let k = 1; k < FFT_N / 2; k++) {
    const f = (k * fs) / FFT_N;
    for (let b = 0; b < bands.length; b++) {
      if (f >= edges[b] && f < edges[b + 1]) {
        bands[b] += power[k];
        break;
      }
    }
  }
  const db = bands.map((p) => 10 * Math.log10(p + 1e-12));
  const mean = db.reduce((s, v) => s + v, 0) / db.length;
  const spec = db.map((v) => v - mean);

  const L = Math.round(ENV_FRAME_SEC * fs);
  const raw: number[] = [];
  for (let f = 0; f < ENV_FRAMES; f++) {
    let e = 0;
    let n = 0;
    for (let i = pre + f * L; i < pre + (f + 1) * L && i < snippet.length; i++, n++) e += snippet[i] * snippet[i];
    raw.push(10 * Math.log10(e / Math.max(n, 1) + 1e-12));
  }
  const top = Math.max(...raw);
  const env = raw.map((v) => Math.max(ENV_FLOOR_DB, v - top));

  let peak = 0;
  for (let i = pre; i < pre + FFT_N && i < snippet.length; i++) peak = Math.max(peak, Math.abs(snippet[i]));
  return { spec, env, peakDb: 20 * Math.log10(Math.max(peak, 1e-9)) };
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const meanAbsDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - (b[i] ?? 0)), 0) / Math.max(a.length, 1);

/** Similarity of two sounds, 0–100. */
export function compareFeatures(a: SoundFeatures, b: SoundFeatures): number {
  const specSim = clamp01(1 - meanAbsDiff(a.spec, b.spec) / 10);
  const envSim = clamp01(1 - meanAbsDiff(a.env, b.env) / 15);
  const levelSim = clamp01(1 - Math.max(0, Math.abs(a.peakDb - b.peakDb) - 4) / 14);
  return 100 * (0.4 * specSim + 0.4 * envSim + 0.2 * levelSim);
}

export const bestScore = (f: SoundFeatures, set: SoundFeatures[]): number =>
  set.reduce((m, s) => Math.max(m, compareFeatures(f, s)), 0);

export function buildModel(shots: SoundFeatures[], recordedOthers: SoundFeatures[]): SoundModel {
  const loo = shots.length > 1 ? shots.map((s, i) => bestScore(s, shots.filter((_, j) => j !== i))) : [100];
  const looMin = Math.min(...loo);
  // A "non-shot" that resembles the shots more than they resemble each other was probably a shot.
  const others = recordedOthers.filter((o) => bestScore(o, shots) < looMin);
  const otherMax = others.length ? Math.max(...others.map((o) => bestScore(o, shots))) : null;
  let threshold: number;
  let quality: MatchQuality;
  if (otherMax === null) {
    threshold = looMin - 15;
    quality = 'untested';
  } else {
    const gap = looMin - otherMax;
    threshold = gap > 0 ? otherMax + gap / 2 : looMin - 3;
    quality = gap >= 20 ? 'excellent' : gap >= 10 ? 'good' : 'weak';
  }
  return { shots, others, threshold: Math.max(35, Math.min(92, threshold)), looMin, otherMax, quality };
}

/** strictness: 0 = normal, positive = stricter (fewer false shots, more risk of missing real ones). */
export function classify(f: SoundFeatures, model: SoundModel, strictness = 0): Verdict {
  const shotScore = bestScore(f, model.shots);
  const otherScore = model.others.length ? bestScore(f, model.others) : 0;
  return {
    isShot: shotScore >= model.threshold + strictness && shotScore >= otherScore + OTHER_MARGIN,
    shotScore: Math.round(shotScore),
    otherScore: Math.round(otherScore)
  };
}

/**
 * Picks the real shots out of everything heard while the user fired (they may cock between
 * shots). Starts from the loudest sound, then grows a cluster of sounds that resemble the
 * shots already accepted, are within 12 dB of the loudest, and don't sound like a recorded
 * non-shot. Cocking clicks fail the resemblance test even when they are nearly as loud.
 */
export function pickShots(candidates: SoundFeatures[], others: SoundFeatures[]): SoundFeatures[] {
  if (candidates.length === 0) return [];
  const loudest = candidates.reduce((a, b) => (b.peakDb > a.peakDb ? b : a));
  const cluster = [loudest];
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of candidates) {
      if (cluster.includes(c) || c.peakDb < loudest.peakDb - 12) continue;
      if (bestScore(c, cluster) >= 70 && (others.length === 0 || bestScore(c, others) < 80)) {
        cluster.push(c);
        grew = true;
      }
    }
  }
  return cluster;
}
