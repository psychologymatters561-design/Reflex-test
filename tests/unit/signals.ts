import { ShotDetector, type DetectorConfig, type DetectorEvent } from '../../src/audio/dsp';
import { extractFeatures, type SoundFeatures } from '../../src/audio/features';
import type { RepTracker } from '../../src/audio/rep';
import type { RepOutcome } from '../../src/types';

export const FS = 48000;

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());
}

export function noise(seconds: number, sigma: number, seed = 1): Float32Array {
  const r = rng(seed);
  const s = new Float32Array(Math.round(seconds * FS));
  for (let i = 0; i < s.length; i++) s[i] = sigma * gauss(r);
  return s;
}

/** Start beep as a mic would hear it: 2 kHz sine, 2 ms attack, 5 ms release. */
export interface BeepOpts {
  amp?: number;
  ms?: number;
  /** Relative amplitudes of the 2nd, 3rd… harmonics (cheap speaker distortion). */
  harmonics?: number[];
  /** Room reverb: exponential tail after the beep ends, time constant in ms. */
  tailMs?: number;
}

export function addBeep(sig: Float32Array, atSec: number, o: BeepOpts = {}): number {
  const { amp = 0.3, ms = 80, harmonics = [], tailMs = 0 } = o;
  const start = Math.round(atSec * FS);
  const dur = ms / 1000;
  const n = Math.round((dur + (tailMs / 1000) * 6) * FS);
  for (let i = 0; i < n && start + i < sig.length; i++) {
    const t = i / FS;
    let env = Math.min(1, t / 0.002, Math.max(0, (dur - t) / 0.005));
    if (tailMs && t > dur - 0.005) env = Math.max(env, Math.exp(-(t - dur + 0.005) / (tailMs / 1000)));
    let x = Math.sin(2 * Math.PI * 2000 * t);
    harmonics.forEach((h, k) => (x += h * Math.sin(2 * Math.PI * 2000 * (k + 2) * t)));
    sig[start + i] += amp * env * x;
  }
  return start;
}

/** A sharp broadband report with an exponential decay (airsoft / clap like). */
export function addShot(sig: Float32Array, atSec: number, amp = 0.6, decayMs = 8, seed = 7): number {
  const r = rng(seed);
  const start = Math.round(atSec * FS);
  for (let i = 0; i < FS * 0.2 && start + i < sig.length; i++) {
    sig[start + i] += amp * Math.exp(-i / ((decayMs / 1000) * FS)) * (2 * r() - 1);
  }
  return start;
}

/** A dull low-frequency thump (door, foot stomp): low-passed noise burst. */
export function addThump(sig: Float32Array, atSec: number, amp = 0.6, seed = 9): number {
  const r = rng(seed);
  const start = Math.round(atSec * FS);
  let y = 0;
  const k = 1 - Math.exp((-2 * Math.PI * 400) / FS);
  for (let i = 0; i < FS * 0.2 && start + i < sig.length; i++) {
    y += ((2 * r() - 1) * 12 - y) * k;
    sig[start + i] += amp * Math.exp(-i / (0.03 * FS)) * y;
  }
  return start;
}

export function detect(sig: Float32Array, cfg: Partial<DetectorConfig> = {}): DetectorEvent[] {
  const det = new ShotDetector(FS, 2000);
  det.setConfig(cfg);
  const out: DetectorEvent[] = [];
  for (let f = 0; f < sig.length; f += 128) det.processBlock(sig.subarray(f, f + 128), f, (e) => out.push(e));
  return out;
}

/** Runs a signal through detector + rep tracker exactly like the worklet/UI pipeline does. */
export function runRep(sig: Float32Array, tracker: RepTracker, cfg: Partial<DetectorConfig> = {}): RepOutcome | null {
  const det = new ShotDetector(FS, 2000);
  det.setConfig(cfg);
  let outcome: RepOutcome | null = null;
  let lastTick = -Infinity;
  for (let f = 0; f < sig.length && !outcome; f += 128) {
    det.processBlock(sig.subarray(f, f + 128), f, (e) => {
      outcome ??= tracker.handle(e);
    });
    if (f - lastTick >= FS * 0.05) {
      lastTick = f;
      outcome ??= tracker.handle({ type: 'tick', frame: f, floor: det.floor, level: 0 });
    }
  }
  return outcome;
}

/** Cocking / racking: two short metallic clicks ~90 ms apart (slide back, slide forward). */
export function addCocking(sig: Float32Array, atSec: number, amp = 0.15, seed = 31, gapMs = 90): number {
  const r = rng(seed);
  const start = Math.round(atSec * FS);
  for (const [off, a] of [
    [0, amp],
    [Math.round((gapMs / 1000) * FS), amp * 0.8]
  ] as const) {
    let prev = 0;
    for (let i = 0; i < FS * 0.03 && start + off + i < sig.length; i++) {
      const n = 2 * r() - 1;
      sig[start + off + i] += a * Math.exp(-i / (0.0015 * FS)) * (n - prev); // first difference = bright click
      prev = n;
    }
  }
  return start;
}

/** A snare-like drum hit from music: noise + 200 Hz body, slow 60 ms decay. */
export function addSnare(sig: Float32Array, atSec: number, amp = 0.4, seed = 51): number {
  const r = rng(seed);
  const start = Math.round(atSec * FS);
  for (let i = 0; i < FS * 0.3 && start + i < sig.length; i++) {
    const t = i / FS;
    sig[start + i] += amp * Math.exp(-t / 0.06) * (0.6 * (2 * r() - 1) + 0.6 * Math.sin(2 * Math.PI * 200 * t));
  }
  return start;
}

/** A sustained music bed (chord), the kind that raises the background level. */
export function addMusicBed(sig: Float32Array, amp = 0.02): void {
  for (let i = 0; i < sig.length; i++) {
    const t = i / FS;
    sig[i] += amp * (Math.sin(2 * Math.PI * 330 * t) + Math.sin(2 * Math.PI * 415 * t) + Math.sin(2 * Math.PI * 494 * t));
  }
}

/** Features of the first transient in a signal (for building/testing the sound model). */
export function featuresOf(add: (s: Float32Array) => void, seed = 3): SoundFeatures {
  const sig = noise(0.8, 0.0005, seed);
  add(sig);
  const ev = detect(sig, { ratio: 7, absMin: 0.005, refractoryMs: 250 }).find((e) => e.type === 'transient');
  if (!ev || ev.type !== 'transient') throw new Error('no transient');
  return extractFeatures(ev.snippet, FS);
}

/** A shot heard from ~5 ft: much quieter, plus a diffuse room-reverb tail. */
export function addFarShot(sig: Float32Array, atSec: number, amp = 0.08, seed = 7, decayMs = 12): number {
  const start = addShot(sig, atSec, amp, decayMs, seed);
  const r = rng(seed + 1000);
  const lag = Math.round(0.003 * FS);
  for (let i = 0; i < FS * 0.3 && start + lag + i < sig.length; i++) sig[start + lag + i] += amp * 0.2 * Math.exp(-i / (0.06 * FS)) * (2 * r() - 1);
  return start;
}

/** Magazine insertion: a dull thud followed ~40 ms later by a latch click. */
export function addMagazine(sig: Float32Array, atSec: number, amp = 0.2, seed = 71): number {
  const r = rng(seed);
  const start = Math.round(atSec * FS);
  let y = 0;
  const k = 1 - Math.exp((-2 * Math.PI * 600) / FS);
  for (let i = 0; i < FS * 0.05 && start + i < sig.length; i++) {
    y += ((2 * r() - 1) * 8 - y) * k;
    sig[start + i] += amp * Math.exp(-i / (0.008 * FS)) * y;
  }
  const click = start + Math.round(0.04 * FS);
  let prev = 0;
  for (let i = 0; i < FS * 0.01 && click + i < sig.length; i++) {
    const n = 2 * r() - 1;
    sig[click + i] += amp * 0.7 * Math.exp(-i / (0.0008 * FS)) * (n - prev);
    prev = n;
  }
  return start;
}
