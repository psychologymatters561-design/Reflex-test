import { toDb } from './dsp';
import { buildModel, pickShots, type SoundClass, type SoundFeatures } from './features';
import type { CalibrationProfile } from '../types';

export interface CalibrationResult {
  profile: CalibrationProfile;
  /** Sounds heard during the shooting step that were not treated as shots. */
  discarded: number;
}

/** `heard.shot` = everything heard during the shooting step; the real shots are picked out. */
export function summarizeCalibration(heard: Record<SoundClass, SoundFeatures[]>, floor: number): CalibrationResult | null {
  const negatives = [...heard.cock, ...heard.magazine, ...heard.other];
  const shots = pickShots(heard.shot, negatives);
  if (shots.length === 0) return null;
  const peaks = shots.map((s) => s.peakDb);
  return {
    discarded: heard.shot.length - shots.length,
    profile: {
      version: 3,
      model: buildModel({ ...heard, shot: shots }),
      minPeak: 10 ** (Math.min(...peaks) / 20),
      meanPeakDbfs: peaks.reduce((a, b) => a + b, 0) / peaks.length,
      floorDbfs: toDb(floor),
      clipped: peaks.some((p) => p >= -0.2),
      createdAt: Date.now()
    }
  };
}
