import { describe, expect, it } from 'vitest';
import { SNIPPET_LEN, SNIPPET_PRE } from '../../src/audio/dsp';
import { addBeep, addCocking, addShot, detect, FS, noise } from './signals';

const MEDIUM = { ratio: 10, absMin: 0.05, refractoryMs: 50 };

describe('ShotDetector', () => {
  it('finds a shot onset to within 0.5 ms and hands over ~85 ms of audio', () => {
    const sig = noise(1.5, 0.001);
    const truth = addShot(sig, 0.7314);
    const ev = detect(sig, MEDIUM).filter((e) => e.type === 'transient');
    expect(ev).toHaveLength(1);
    expect(Math.abs(ev[0].frame - truth)).toBeLessThanOrEqual(FS * 0.0005);
    if (ev[0].type !== 'transient') return;
    expect(ev[0].tonalRatio).toBeLessThan(0.2);
    expect(ev[0].snippet).toHaveLength(SNIPPET_LEN);
    // the snippet is aligned: silence before the onset, the shot right after it
    const before = Math.max(...Array.from(ev[0].snippet.subarray(0, SNIPPET_PRE - 8), Math.abs));
    const after = Math.max(...Array.from(ev[0].snippet.subarray(SNIPPET_PRE, SNIPPET_PRE + 64), Math.abs));
    expect(after).toBeGreaterThan(20 * before);
  });

  it('recognises the beep as a tone with ≤2 ms onset error, and its onset transient as tonal', () => {
    const sig = noise(1.5, 0.001);
    const truth = addBeep(sig, 0.5);
    const ev = detect(sig, MEDIUM);
    const tones = ev.filter((e) => e.type === 'tone');
    expect(tones).toHaveLength(1);
    expect(tones[0].frame - truth).toBeGreaterThanOrEqual(0);
    expect(tones[0].frame - truth).toBeLessThanOrEqual(FS * 0.002);
    for (const t of ev) if (t.type === 'transient') expect(t.tonalRatio).toBeGreaterThan(0.8);
  });

  it('never mistakes a long, reverberant shot for the beep', () => {
    const sig = noise(1.5, 0.001);
    addShot(sig, 0.5, 0.8, 40);
    expect(detect(sig, MEDIUM).filter((e) => e.type === 'tone')).toHaveLength(0);
  });

  it('stays silent through 30 s of background noise', () => {
    const ev = detect(noise(30, 0.003, 42), { ratio: 10, absMin: 1e-4 });
    expect(ev.filter((e) => e.type === 'transient')).toHaveLength(0);
  });

  it('does not re-trigger on a decaying tail or an echo inside 50 ms', () => {
    const sig = noise(1, 0.001);
    addShot(sig, 0.3, 0.8, 40);
    addShot(sig, 0.33, 0.3, 8, 11);
    expect(detect(sig, MEDIUM).filter((e) => e.type === 'transient')).toHaveLength(1);
  });

  it('catches a shot 150 ms after a cocking click (separate onsets)', () => {
    const sig = noise(1, 0.001);
    addCocking(sig, 0.3, 0.2);
    const shot = addShot(sig, 0.45);
    const ev = detect(sig, MEDIUM).filter((e) => e.type === 'transient');
    expect(ev.some((e) => Math.abs(e.frame - shot) <= FS * 0.0005)).toBe(true);
  });
});
