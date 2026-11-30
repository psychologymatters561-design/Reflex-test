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

/**
 * Trigger presets. With gun matching on, the trigger can be very sensitive (down to ~18 dB
 * below the quietest calibration shot at medium), because recognition rejects everything that
 * isn't your shot. That margin covers shooting from several metres further away than you
 * calibrated. With matching off, every trigger counts, so it stays stricter.
 */
const PRESETS: Record<Sensitivity, { ratio: number; absScale: number; defaultAbs: number }> = {
  low: { ratio: 8, absScale: 0.25, defaultAbs: 0.08 },
  medium: { ratio: 6, absScale: 0.12, defaultAbs: 0.03 },
  high: { ratio: 4, absScale: 0.06, defaultAbs: 0.012 }
};

/** Extra score a sound needs on top of the calibrated threshold. */
export const MATCH_STRICTNESS: Record<Exclude<Matching, 'off'>, number> = { normal: 0, strict: 8 };

/** Settings while recording calibration sounds: catch even quiet sounds from across the room. */
export const CALIBRATION_SHOTS_CONFIG: DetectorConfig = { ratio: 5, absMin: 0.003, refractoryMs: 250 };
export const CALIBRATION_OTHERS_CONFIG: DetectorConfig = { ratio: 5, absMin: 0.003, refractoryMs: 50 };

export function detectorConfigFor(sens: Sensitivity, calib: CalibrationProfile | null, matching: Matching): DetectorConfig {
  const p = PRESETS[sens];
  if (calib && matching !== 'off') return { ratio: p.ratio, absMin: Math.min(0.5, Math.max(0.002, calib.minPeak * p.absScale)), refractoryMs: 50 };
  return { ratio: p.ratio + 4, absMin: calib ? Math.max(0.003, calib.minPeak * p.absScale * 2) : p.defaultAbs, refractoryMs: 50 };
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
