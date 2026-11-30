import { describe, expect, it } from 'vitest';
import { buildModel, classify, emptyClasses, pickShots, teach } from '../../src/audio/features';
import { addCocking, addFarShot, addMagazine, addShot, addSnare, featuresOf } from './signals';

const shot = (seed: number, amp = 0.6, decay = 12) => featuresOf((s) => addShot(s, 0.35, amp, decay, seed), seed);
const far = (seed: number, amp = 0.08) => featuresOf((s) => addFarShot(s, 0.35, amp, seed), seed);
const cock = (seed: number, amp = 0.15, gap = 90) => featuresOf((s) => addCocking(s, 0.35, amp, seed, gap), seed);
const mag = (seed: number, amp = 0.2) => featuresOf((s) => addMagazine(s, 0.35, amp, seed), seed);
const snare = (seed: number) => featuresOf((s) => addSnare(s, 0.35, 0.4, seed), seed);

describe('sound model (shot / cocking / magazine / other)', () => {
  const model = buildModel({
    shot: [1, 2, 3, 4, 5].map((k) => shot(k, 0.5 + k * 0.03, 10 + k)),
    cock: [11, 12, 13].map((k) => cock(k)),
    magazine: [14, 15, 16].map((k) => mag(k)),
    other: []
  });

  it('separates shots from cocking and the magazine', () => {
    expect(['excellent', 'good']).toContain(model.quality);
    expect(model.looMin).toBeGreaterThan(model.nearestOther!);
  });

  it('accepts new shots of the same gun', () => {
    for (const k of [21, 22, 23, 24, 25]) expect(classify(shot(k, 0.55, 12), model).isShot).toBe(true);
  });

  it('recognises shots from 5 ft away (~18 dB quieter, with room reverb) without recalibrating', () => {
    for (const k of [26, 27, 28, 29]) expect(classify(far(k), model).isShot).toBe(true);
  });

  it('names cocking as cocking, even when it is as loud as the shot', () => {
    for (const k of [31, 32, 33]) expect(classify(cock(k), model)).toMatchObject({ isShot: false, label: 'cock' });
    for (const k of [34, 35]) expect(classify(cock(k, 0.6, 110), model)).toMatchObject({ isShot: false, label: 'cock' });
  });

  it('names the magazine as the magazine', () => {
    for (const k of [41, 42, 43]) expect(classify(mag(k), model)).toMatchObject({ isShot: false, label: 'magazine' });
  });

  it('rejects drum hits from music it never heard', () => {
    for (const k of [51, 52, 53]) expect(classify(snare(k), model).isShot).toBe(false);
  });

  it('learns from a correction: a missed sound becomes a recognised shot', () => {
    const odd = shot(61, 0.5, 35); // a much longer, different-sounding report
    const before = classify(odd, model).isShot;
    const taught = teach(model, 'shot', odd);
    expect(classify(shot(62, 0.5, 35), taught).isShot).toBe(true);
    expect(before || !classify(shot(62, 0.5, 35), model).isShot).toBe(true);
  });
});

describe('picking the shots during calibration', () => {
  it('ignores cocking near the phone that is LOUDER than shots fired from 5 ft', () => {
    const negatives = [cock(71), cock(72), mag(73)];
    const heard = [cock(74, 0.5), far(75), cock(76, 0.5), far(77), cock(78, 0.5), far(79)];
    const picked = pickShots(heard, negatives);
    expect(picked).toHaveLength(3);
    expect(picked.every((p) => heard.indexOf(p) % 2 === 1)).toBe(true);
  });

  it('still finds the shots when the cocking step was skipped', () => {
    const heard = [shot(81), cock(82, 0.5), shot(83), cock(84, 0.5), shot(85)];
    expect(pickShots(heard, [])).toHaveLength(3);
  });

  it('drops a "non-shot" example that was really a shot fired by mistake', () => {
    const c = emptyClasses();
    c.shot = [1, 2, 3, 4].map((k) => shot(k));
    c.cock = [cock(91), shot(92)];
    expect(buildModel(c).classes.cock).toHaveLength(1);
  });
});
