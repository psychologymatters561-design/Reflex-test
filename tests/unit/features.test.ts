import { describe, expect, it } from 'vitest';
import { buildModel, classify, pickShots } from '../../src/audio/features';
import { addCocking, addShot, addSnare, featuresOf } from './signals';

const shot = (seed: number, amp = 0.6, decay = 12) => featuresOf((s) => addShot(s, 0.35, amp, decay, seed), seed);
const cock = (seed: number, amp = 0.15, gap = 90) => featuresOf((s) => addCocking(s, 0.35, amp, seed, gap), seed);
const snare = (seed: number) => featuresOf((s) => addSnare(s, 0.35, 0.4, seed), seed);

describe('sound model', () => {
  const shots = [1, 2, 3, 4, 5].map((k) => shot(k, 0.5 + k * 0.03, 10 + k));
  const others = [11, 12, 13].map((k) => cock(k));
  const model = buildModel(shots, others);

  it('learns a clear separation between shots and cocking', () => {
    expect(['excellent', 'good']).toContain(model.quality);
    expect(model.looMin).toBeGreaterThan(model.otherMax!);
  });

  it('accepts new shots of the same gun', () => {
    for (const k of [21, 22, 23, 24, 25]) expect(classify(shot(k, 0.55, 12), model).isShot).toBe(true);
  });

  it('rejects cocking, even when it is as loud as the shot', () => {
    for (const k of [31, 32, 33]) expect(classify(cock(k), model).isShot).toBe(false);
    for (const k of [34, 35]) expect(classify(cock(k, 0.6, 110), model).isShot).toBe(false);
  });

  it('rejects drum hits from music it never heard during calibration', () => {
    for (const k of [41, 42, 43]) expect(classify(snare(k), model).isShot).toBe(false);
  });

  it('picks the real shots out of a calibration where the user cocked between shots', () => {
    const heard = [shot(61), cock(62), shot(63), cock(64), shot(65), cock(66)];
    expect(pickShots(heard, [])).toHaveLength(3);
  });

  it('drops a "non-shot" that was really a shot fired by mistake', () => {
    expect(buildModel(shots, [...others, shot(71)]).others).toHaveLength(3);
  });
});
