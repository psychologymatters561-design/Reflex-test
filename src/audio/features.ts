/**
 * Sound recognition: what is this sound — YOUR shot, cocking, the magazine, or something else?
 *
 * Each sound becomes two loudness-independent features (so a shot from 5 ft matches a shot
 * from 1 ft):
 *  - spec: spectral shape of the attack (1/3-octave dB, level removed, 2 Welch windows ≈ 32 ms)
 *  - env:  loudness envelope over the first 40 ms in 2 ms steps (mostly the direct sound, little
 *          room echo), dB relative to its own peak, floored at
 *          −35 dB so room reverb (stronger at a distance) barely matters.
 *          A shot is one burst with a decay; cocking is click-clack; a magazine is a thud-click.
 * peakDb is kept for information and for the trigger level only — never for matching.
 *
 * The model keeps every calibration example per class and labels a new sound by the class it
 * is closest to (nearest neighbour). It counts as a shot only if "shot" wins by a margin and the
 * sound is at least as shot-like as the floor learned from the non-shot examples.
 */
import { fft, SNIPPET_PRE } from './dsp';

export type SoundClass = 'shot' | 'cock' | 'magazine' | 'other';
export const SOUND_CLASSES: SoundClass[] = ['shot', 'cock', 'magazine', 'other'];
export const CLASS_LABEL: Record<SoundClass | 'unknown', string> = {
  shot: '💥 shot',
  cock: '🔫 cocking',
  magazine: '📥 magazine',
  other: '🎵 other sound',
  unknown: '❔ unknown sound'
};

export interface SoundFeatures {
  spec: number[];
  env: number[];
  peakDb: number;
}

export type MatchQuality = 'excellent' | 'good' | 'weak' | 'untested';

export interface SoundModel {
  classes: Record<SoundClass, SoundFeatures[]>;
  /** A sound needs at least this shot similarity (0–100) to count as a shot. */
  floor: number;
  /** How alike the calibration shots are (lowest leave-one-out score). */
  looMin: number;
  /** The most shot-like any recorded non-shot ever was (null: none recorded). */
  nearestOther: number | null;
  quality: MatchQuality;
}

export interface Verdict {
  label: SoundClass | 'unknown';
  isShot: boolean;
  shotScore: number;
  scores: Record<SoundClass, number>;
}

const FFT_N = 1024;
const WELCH_HOP = 512;
const WELCH_FRAMES = 2;
const ENV_FRAMES = 20;
const ENV_FRAME_SEC = 0.002;
const ENV_FLOOR_DB = -35;
const UNKNOWN_BELOW = 40;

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

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const meanAbsDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - (b[i] ?? 0)), 0) / Math.max(a.length, 1);

/** Similarity of two sounds, 0–100, independent of how loud they were. */
export function compareFeatures(a: SoundFeatures, b: SoundFeatures): number {
  const specSim = clamp(1 - meanAbsDiff(a.spec, b.spec) / 10, 0, 1);
  const envSim = clamp(1 - meanAbsDiff(a.env, b.env) / 12, 0, 1);
  return 100 * (0.55 * specSim + 0.45 * envSim);
}

export const bestScore = (f: SoundFeatures, set: SoundFeatures[]): number =>
  set.reduce((m, s) => Math.max(m, compareFeatures(f, s)), 0);

export const emptyClasses = (): Record<SoundClass, SoundFeatures[]> => ({ shot: [], cock: [], magazine: [], other: [] });

export function buildModel(input: Record<SoundClass, SoundFeatures[]>): SoundModel {
  const shots = input.shot;
  const loo = shots.length > 1 ? shots.map((s, i) => bestScore(s, shots.filter((_, j) => j !== i))) : [100];
  const looMin = Math.min(...loo);
  const classes = emptyClasses();
  classes.shot = shots;
  let nearestOther: number | null = null;
  for (const c of ['cock', 'magazine', 'other'] as const) {
    // A "non-shot" that resembles the shots more than they resemble each other was probably a shot.
    classes[c] = input[c].filter((o) => shots.length === 0 || bestScore(o, shots) < looMin);
    for (const o of classes[c]) nearestOther = Math.max(nearestOther ?? 0, bestScore(o, shots));
  }
  let floor: number;
  let quality: MatchQuality;
  // The floor guards against sounds the model has never heard (they sit near the non-shots),
  // while leaving room for the same shot from further away (≈10 points lower than up close).
  if (nearestOther === null) {
    floor = clamp(looMin - 28, 45, 70);
    quality = 'untested';
  } else {
    floor = clamp(Math.min(Math.max(nearestOther + 8, looMin - 30), looMin - 10), 45, 80);
    const gap = looMin - nearestOther;
    quality = gap >= 25 ? 'excellent' : gap >= 12 ? 'good' : 'weak';
  }
  return { classes, floor, looMin, nearestOther, quality };
}

/** Adds one labelled example (a correction from the user) and re-learns. */
export function teach(model: SoundModel, cls: SoundClass, f: SoundFeatures): SoundModel {
  const classes = { ...model.classes, [cls]: [...model.classes[cls], f].slice(-40) };
  return buildModel(classes);
}

/** strictness: 0 = normal; higher = fewer false shots, more risk of missing a real one. */
export function classify(f: SoundFeatures, model: SoundModel, strictness = 0): Verdict {
  const scores = { shot: 0, cock: 0, magazine: 0, other: 0 } as Record<SoundClass, number>;
  for (const c of SOUND_CLASSES) scores[c] = Math.round(bestScore(f, model.classes[c]));
  let label: SoundClass | 'unknown' = 'unknown';
  let top = UNKNOWN_BELOW - 1;
  for (const c of SOUND_CLASSES) {
    if (model.classes[c].length && scores[c] > top) {
      top = scores[c];
      label = c;
    }
  }
  const bestNonShot = Math.max(scores.cock, scores.magazine, scores.other);
  const isShot = scores.shot >= model.floor + strictness && scores.shot >= bestNonShot + 3 + strictness / 2;
  return { label: isShot ? 'shot' : label === 'shot' ? 'unknown' : label, isShot, shotScore: scores.shot, scores };
}

/**
 * Picks the real shots out of everything heard while the user fired. Sounds that match the
 * recorded cocking / magazine / background examples are dropped; then the cluster is grown from
 * the most typical remaining sound (not the loudest — cocking near the phone can be louder than a
 * shot from 5 ft).
 */
export function pickShots(candidates: SoundFeatures[], negatives: SoundFeatures[]): SoundFeatures[] {
  // Drop sounds that strongly match a recorded cocking / magazine / background example —
  // unless that would leave too few to be the shots (then a real shot was probably recorded
  // as a "non-shot" by mistake, and the filter can't be trusted).
  const notNegative = candidates.filter((c) => negatives.length === 0 || bestScore(c, negatives) < 72);
  const pool = notNegative.length >= 3 ? notNegative : candidates;
  if (pool.length === 0) return [];
  const typicality = (c: SoundFeatures) => {
    const s = pool.filter((x) => x !== c).map((x) => compareFeatures(c, x)).sort((a, b) => b - a);
    const k = Math.min(3, s.length);
    return k ? s.slice(0, k).reduce((a, b) => a + b, 0) / k : 0;
  };
  const seed = pool.reduce((a, b) => (typicality(b) > typicality(a) ? b : a));
  const cluster = [seed];
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of pool) {
      if (cluster.includes(c) || c.peakDb < seed.peakDb - 24) continue;
      if (bestScore(c, cluster) >= 65) {
        cluster.push(c);
        grew = true;
      }
    }
  }
  return cluster;
}
