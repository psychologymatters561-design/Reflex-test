import { toDb } from './dsp';
import { buildModel, pickShots, type SoundFeatures } from './features';
import type { CalibrationProfile } from '../types';

export interface CalibrationResult {
  profile: CalibrationProfile;
  /** Sounds heard during the shooting step that were treated as handling/cocking, not shots. */
  discarded: number;
}

export function summarizeCalibration(
  heardWhileShooting: SoundFeatures[],
  others: SoundFeatures[],
  floor: number
): CalibrationResult | null {
  const shots = pickShots(heardWhileShooting, others);
  if (shots.length === 0) return null;
  const peaks = shots.map((s) => s.peakDb);
  return {
    discarded: heardWhileShooting.length - shots.length,
    profile: {
      version: 2,
      model: buildModel(shots, others),
      minPeak: 10 ** (Math.min(...peaks) / 20),
      meanPeakDbfs: peaks.reduce((a, b) => a + b, 0) / peaks.length,
      floorDbfs: toDb(floor),
      clipped: peaks.some((p) => p >= -0.2),
      createdAt: Date.now()
    }
  };
}
