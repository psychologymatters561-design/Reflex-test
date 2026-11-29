import { meanVector, similarity, toDb } from './dsp';
import type { CalibrationProfile } from '../types';

export interface CalibrationSample {
  peak: number;
  features: number[];
}

export function summarizeCalibration(samples: CalibrationSample[], floor: number): CalibrationProfile | null {
  if (samples.length === 0) return null;
  const peaks = samples.map((s) => s.peak);
  const sims: number[] = [];
  for (let i = 0; i < samples.length; i++)
    for (let j = i + 1; j < samples.length; j++) sims.push(similarity(samples[i].features, samples[j].features));
  const consistency = sims.length ? (sims.reduce((a, b) => a + b, 0) / sims.length) * 100 : 100;
  return {
    template: meanVector(samples.map((s) => s.features)),
    minPeak: Math.min(...peaks),
    meanPeakDbfs: peaks.reduce((a, p) => a + toDb(p), 0) / peaks.length,
    floorDbfs: toDb(floor),
    consistency: Math.round(Math.max(0, consistency)),
    shots: samples.length,
    clipped: peaks.some((p) => p >= 0.98),
    createdAt: Date.now()
  };
}
