import type { CalibrationProfile, Matching, Sensitivity } from '../types';
import type { DetectorConfig } from './dsp';

export const BEEP_HZ = 2000;
export const BEEP_MS = 80;
/** Responses faster than this are anticipation, not reaction (the athletics false-start rule). */
export const BLIND_MS = 100;
/** How long after the scheduled beep we search the mic signal for it. */
export const BEEP_SEARCH_MS = 600;
export const SHOT_TIMEOUT_MS = 6000;
export const MIN_DELAY_S = 1;
export const MAX_DELAY_S = 50;
/** Auto mode: pause after each result (spoken result + time to reset / cock), detector off. */
export const AUTO_RESET_MS = 5000;
/** Auto mode stops itself after this many reps in a row with no shot (you walked away). */
export const AUTO_MAX_MISSES = 3;

const PRESETS: Record<Sensitivity, { ratio: number; absScale: number; defaultAbs: number }> = {
  low: { ratio: 14, absScale: 0.45, defaultAbs: 0.1 },
  medium: { ratio: 10, absScale: 0.3, defaultAbs: 0.05 },
  high: { ratio: 7, absScale: 0.18, defaultAbs: 0.02 }
};

/** Extra score a sound needs on top of the calibrated threshold. */
export const MATCH_STRICTNESS: Record<Exclude<Matching, 'off'>, number> = { normal: 0, strict: 7 };

/** Settings while recording calibration sounds: catch everything, but one event per shot. */
export const CALIBRATION_CONFIG: DetectorConfig = { ratio: 7, absMin: 0.005, refractoryMs: 250 };
export const CALIBRATION_OTHERS_CONFIG: DetectorConfig = { ratio: 7, absMin: 0.005, refractoryMs: 50 };

export function detectorConfigFor(sens: Sensitivity, calib: CalibrationProfile | null): DetectorConfig {
  const p = PRESETS[sens];
  const absMin = calib ? Math.min(0.5, Math.max(0.003, calib.minPeak * p.absScale)) : p.defaultAbs;
  return { ratio: p.ratio, absMin, refractoryMs: 50 };
}

interface TestOverrides {
  minDelayS?: number;
  maxDelayS?: number;
  resetMs?: number;
  silent?: boolean;
}
/** Tests may shorten waits via window.__reflexTestConfig. */
export const testOverrides = (): TestOverrides =>
  (globalThis as { __reflexTestConfig?: TestOverrides }).__reflexTestConfig ?? {};

/** Uniform random wait before the beep. */
export function randomDelaySec(rand: () => number = Math.random): number {
  const o = testOverrides();
  const min = o.minDelayS ?? MIN_DELAY_S;
  const max = o.maxDelayS ?? MAX_DELAY_S;
  return min + rand() * (max - min);
}
