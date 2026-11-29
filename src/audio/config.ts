import type { CalibrationProfile, Sensitivity } from '../types';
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
export const STRICT_MIN_CONFIDENCE = 60;

const PRESETS: Record<Sensitivity, { ratio: number; absScale: number; defaultAbs: number }> = {
  low: { ratio: 14, absScale: 0.5, defaultAbs: 0.1 },
  medium: { ratio: 10, absScale: 0.35, defaultAbs: 0.05 },
  high: { ratio: 7, absScale: 0.2, defaultAbs: 0.02 }
};

/** Permissive settings used while recording calibration shots. */
export const CALIBRATION_CONFIG: DetectorConfig = { ratio: 7, absMin: 0.005, refractoryMs: 250 };

export function detectorConfigFor(sens: Sensitivity, calib: CalibrationProfile | null): DetectorConfig {
  const p = PRESETS[sens];
  const absMin = calib ? Math.min(0.5, Math.max(0.003, calib.minPeak * p.absScale)) : p.defaultAbs;
  return { ratio: p.ratio, absMin, refractoryMs: 100 };
}

/** Uniform random wait before the beep. Tests may narrow the range via window.__reflexTestConfig. */
export function randomDelaySec(rand: () => number = Math.random): number {
  const o = (globalThis as { __reflexTestConfig?: { minDelayS?: number; maxDelayS?: number } }).__reflexTestConfig;
  const min = o?.minDelayS ?? MIN_DELAY_S;
  const max = o?.maxDelayS ?? MAX_DELAY_S;
  return min + rand() * (max - min);
}
