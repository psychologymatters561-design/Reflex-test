import { describe, expect, it } from 'vitest';
import { bandFeatures, similarity, SNIPPET_LEN } from '../../src/audio/dsp';
import { addBeep, addShot, addThump, detect, FS, noise } from './signals';

const MEDIUM = { ratio: 10, absMin: 0.05, refractoryMs: 100 };

describe('ShotDetector', () => {
  it('finds a shot onset to within 0.5 ms', () => {
    const sig = noise(1.5, 0.001);
    const truth = addShot(sig, 0.7314);
    const ev = detect(sig, MEDIUM).filter((e) => e.type === 'transient');
    expect(ev).toHaveLength(1);
    expect(Math.abs(ev[0].frame - truth)).toBeLessThanOrEqual(FS * 0.0005);
    expect(ev[0].type === 'transient' && ev[0].tonalRatio).toBeLessThan(0.2);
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

  it('ignores echoes inside the refractory window', () => {
    const sig = noise(1, 0.001);
    addShot(sig, 0.3);
    addShot(sig, 0.35, 0.3, 8, 11); // echo 50 ms later
    expect(detect(sig, MEDIUM).filter((e) => e.type === 'transient')).toHaveLength(1);
  });
});

describe('fingerprint', () => {
  const snippetOf = (add: (s: Float32Array) => void) => {
    const sig = noise(0.5, 0.0005, 3);
    add(sig);
    const ev = detect(sig, { ratio: 7, absMin: 0.005 }).find((e) => e.type === 'transient');
    if (!ev || ev.type !== 'transient') throw new Error('no transient');
    expect(ev.snippet).toHaveLength(SNIPPET_LEN);
    return bandFeatures(ev.snippet, FS);
  };

  it('scores two shots of the same kind as similar and a thump as different', () => {
    const a = snippetOf((s) => addShot(s, 0.35, 0.6, 8, 1));
    const b = snippetOf((s) => addShot(s, 0.35, 0.4, 8, 2));
    const thump = snippetOf((s) => addThump(s, 0.35));
    expect(similarity(a, b)).toBeGreaterThan(0.85);
    expect(similarity(a, thump)).toBeLessThan(similarity(a, b) - 0.5);
  });
});
