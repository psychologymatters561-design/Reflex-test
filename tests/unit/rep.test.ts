import { describe, expect, it } from 'vitest';
import { bandFeatures } from '../../src/audio/dsp';
import { RepTracker, type RepParams } from '../../src/audio/rep';
import { addBeep, addShot, addThump, detect, FS, noise, runRep } from './signals';

const CFG = { ratio: 10, absMin: 0.05, refractoryMs: 100 };
const LAT = 0.037; // pretend speaker + mic latency: 37 ms
const SCHEDULED = 1.0; // beep scheduled 1 s into the rep

const tracker = (over: Partial<RepParams> = {}) =>
  new RepTracker({
    startFrame: 0,
    beepFrame: Math.round(SCHEDULED * FS),
    sampleRate: FS,
    fallbackLatencyFrames: Math.round(LAT * FS),
    template: null,
    strictMatch: false,
    features: (s) => bandFeatures(s, FS),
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

  it('strict match skips sounds that do not match the calibrated fingerprint', () => {
    const cal = noise(0.5, 0.0005, 5);
    addThump(cal, 0.35);
    const ev = detect(cal, { ratio: 7, absMin: 0.005 }).find((e) => e.type === 'transient');
    if (!ev || ev.type !== 'transient') throw new Error('no calibration transient');
    const template = bandFeatures(ev.snippet, FS);

    const sig = noise(3, 0.001);
    addBeep(sig, SCHEDULED + LAT);
    addShot(sig, SCHEDULED + LAT + 0.3); // broadband: doesn't match the thump template
    addThump(sig, SCHEDULED + LAT + 0.6, 0.6, 21); // matches
    const t = tracker({ template, strictMatch: true });
    const out = runRep(sig, t, CFG);
    expect(t.rejected).toBe(1);
    expect(out?.kind === 'shot' && Math.round(out.reactionMs / 10)).toBe(60);
  });
});
