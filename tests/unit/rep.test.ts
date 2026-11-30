import { describe, expect, it } from 'vitest';
import { RepTracker, type Judge, type RepParams } from '../../src/audio/rep';
import { buildModel, classify, extractFeatures } from '../../src/audio/features';
import { detectorConfigFor } from '../../src/audio/config';
import { addBeep, addCocking, addFarShot, addMagazine, addMusicBed, addShot, addSnare, featuresOf, FS, noise, runRep } from './signals';

const CFG = { ratio: 10, absMin: 0.05, refractoryMs: 50 };
const LAT = 0.037; // pretend speaker + mic latency: 37 ms
const SCHEDULED = 1.0; // beep scheduled 1 s into the rep

const tracker = (over: Partial<RepParams> = {}) =>
  new RepTracker({
    startFrame: 0,
    beepFrame: Math.round(SCHEDULED * FS),
    sampleRate: FS,
    fallbackLatencyFrames: Math.round(LAT * FS),
    judge: null,
    ...over
  });

describe('RepTracker', () => {
  it('measures beep→shot from the mic signal; device latency cancels out', () => {
    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    addShot(sig, SCHEDULED + LAT + 0.2437);
    const out = runRep(sig, tracker(), CFG);
    expect(out?.kind).toBe('shot');
    if (out?.kind !== 'shot') return;
    expect(out.timing).toBe('acoustic');
    expect(Math.abs(out.reactionMs - 243.7)).toBeLessThan(2);
  });

  it('falls back to estimated latency when the mic cannot hear the beep', () => {
    const sig = noise(3, 0.001);
    addShot(sig, SCHEDULED + LAT + 0.25);
    const out = runRep(sig, tracker(), CFG);
    expect(out?.kind === 'shot' && out.timing).toBe('estimated');
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 250)).toBeLessThan(1);
  });

  it('flags a shot before the beep as a false start', () => {
    const sig = noise(3, 0.001);
    addShot(sig, 0.6);
    addBeep(sig, SCHEDULED + LAT);
    const out = runRep(sig, tracker(), CFG);
    expect(out?.kind).toBe('false-start');
    expect(out?.kind === 'false-start' && out.offsetMs).toBeLessThan(-400);
  });

  it('flags a "reaction" under 100 ms as anticipation', () => {
    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    addShot(sig, SCHEDULED + LAT + 0.06);
    const out = runRep(sig, tracker(), CFG);
    expect(out?.kind).toBe('false-start');
    expect(out?.kind === 'false-start' && Math.abs(out.offsetMs - 60)).toBeLessThan(3);
  });

  it('handles a distorted phone speaker (harmonics) without false starts', () => {
    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT, { amp: 0.5, harmonics: [0.3, 0.15] });
    addShot(sig, SCHEDULED + LAT + 0.15);
    const out = runRep(sig, tracker(), CFG);
    expect(out?.kind === 'shot' && out.timing).toBe('acoustic');
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 150)).toBeLessThan(2);
  });

  it('catches a fast shot right after a loud, echoing beep', () => {
    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT, { amp: 0.9, tailMs: 25 });
    addShot(sig, SCHEDULED + LAT + 0.13);
    const out = runRep(sig, tracker(), CFG);
    expect(out?.kind).toBe('shot');
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 130)).toBeLessThan(2);
  });

  it('reports no shot after the timeout', () => {
    const sig = noise(8, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    expect(runRep(sig, tracker(), CFG)?.kind).toBe('no-shot');
  });

});

describe('RepTracker with a calibrated gun', () => {
  const model = buildModel({
    shot: [1, 2, 3, 4, 5].map((k) => featuresOf((s) => addShot(s, 0.35, 0.5 + k * 0.03, 10 + k, k), k)),
    cock: [11, 12, 13].map((k) => featuresOf((s) => addCocking(s, 0.35, 0.15, k), k)),
    magazine: [14, 15, 16].map((k) => featuresOf((s) => addMagazine(s, 0.35, 0.2, k), k)),
    other: []
  });
  const judgeWith = (strictness: number): Judge => (snip) => {
    const features = extractFeatures(snip, FS);
    const v = classify(features, model, strictness);
    return { isShot: v.isShot, score: v.shotScore, label: v.label, features };
  };
  const judge = judgeWith(0);

  it('ignores cocking and the magazine during the wait (no false start) and times the real shot', () => {
    const sig = noise(3, 0.001);
    addCocking(sig, 0.3, 0.15, 81);
    addMagazine(sig, 0.6, 0.2, 89);
    addBeep(sig, SCHEDULED + LAT);
    addShot(sig, SCHEDULED + LAT + 0.31, 0.55, 12, 82);
    const t = tracker({ judge });
    const out = runRep(sig, t, CFG);
    expect(out?.kind).toBe('shot');
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 310)).toBeLessThan(2);
    expect(t.heard.map((h) => h.judgement.label)).toEqual(expect.arrayContaining(['cock', 'magazine', 'shot']));
  });

  it('skips a cocking sound right after the beep and waits for the shot', () => {
    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    addCocking(sig, SCHEDULED + LAT + 0.15, 0.3, 83);
    addShot(sig, SCHEDULED + LAT + 0.42, 0.55, 12, 84);
    const out = runRep(sig, tracker({ judge }), CFG);
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 420)).toBeLessThan(2);
  });

  it('catches a shot fired from 5 ft (much quieter than calibration) with the calibrated trigger level', () => {
    const cal = { version: 3 as const, model, minPeak: 0.5, meanPeakDbfs: -5, floorDbfs: -60, clipped: false, createdAt: 0 };
    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    addFarShot(sig, SCHEDULED + LAT + 0.27, 0.08, 90);
    const out = runRep(sig, tracker({ judge }), detectorConfigFor('medium', cal, 'normal'));
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 270)).toBeLessThan(2);
  });

  it('ignores music (drum hits over a chord) before and after the beep', () => {
    const sig = noise(3, 0.001);
    addMusicBed(sig);
    addSnare(sig, 0.5, 0.4, 85);
    addBeep(sig, SCHEDULED + LAT);
    addSnare(sig, SCHEDULED + LAT + 0.2, 0.4, 86);
    addShot(sig, SCHEDULED + LAT + 0.35, 0.55, 12, 87);
    const out = runRep(sig, tracker({ judge }), CFG);
    expect(out?.kind === 'shot' && Math.abs(out.reactionMs - 350)).toBeLessThan(2);
  });

  it('still calls a real shot during the wait a false start', () => {
    const sig = noise(3, 0.001);
    addShot(sig, 0.6, 0.55, 12, 88);
    expect(runRep(sig, tracker({ judge }), CFG)?.kind).toBe('false-start');
  });

  it('after a missed shot, points at the sound that was most likely the shot, with its time', () => {
    const sig = noise(8, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    addShot(sig, SCHEDULED + LAT + 0.33, 0.55, 12, 91);
    const t = tracker({ judge: judgeWith(100) }); // impossibly strict: the shot is rejected
    expect(runRep(sig, t, CFG)?.kind).toBe('no-shot');
    const m = t.likelyMissedShot();
    expect(m && Math.abs(m.reactionMs - 330)).toBeLessThan(2);
  });
});
