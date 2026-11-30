import { describe, expect, it } from 'vitest';
import { findPlayer, parseCommand } from '../../src/services/voice';
import { computeStats } from '../../src/services/stats';
import { detectorConfigFor, MAX_DELAY_S, MIN_DELAY_S, randomDelaySec } from '../../src/audio/config';
import type { Player } from '../../src/types';

describe('parseCommand', () => {
  it.each([
    ['start session', { type: 'start' }],
    ['Start the session.', { type: 'start' }],
    ['okay START SESSION please', { type: 'start' }],
    ['start section', { type: 'start' }],
    ['start session for Alex', { type: 'start', playerName: 'alex' }],
    ['Start the session for Mary Jane', { type: 'start', playerName: 'mary jane' }],
    ['end session', { type: 'end' }],
    ['stop the session', { type: 'end' }],
    ['stop', { type: 'end' }],
    ['auto mode', { type: 'auto' }],
    ['Start auto mode', { type: 'auto' }],
    ['go automatic', { type: 'auto' }]
  ])('%s', (text, expected) => expect(parseCommand(text)).toEqual(expected));

  it.each(['bring it', 'start', 'session', 'start the session for in 5 seconds?'.replace('for in 5 seconds?', 'in 5 seconds')])(
    'ignores "%s" (no spoken delays: the beep is always random)',
    (text) => {
      const c = parseCommand(text);
      expect(c === null || (c.type === 'start' && c.playerName === undefined)).toBe(true);
    }
  );
});

describe('findPlayer', () => {
  const ps: Player[] = ['Alex', 'Mary Jane', 'Sam'].map((name, i) => ({ id: String(i), name, photoDataURL: '' }));
  it('matches case-insensitively, partially, and with trailing words', () => {
    expect(findPlayer('alex', ps)?.name).toBe('Alex');
    expect(findPlayer('mary', ps)?.name).toBe('Mary Jane');
    expect(findPlayer('sam now', ps)?.name).toBe('Sam');
    expect(findPlayer('zoe', ps)).toBeUndefined();
  });
});

describe('computeStats', () => {
  it('handles empty input', () => expect(computeStats([])).toBeNull());
  it('computes mean, median, sample SD, best, worst', () => {
    const s = computeStats([200, 220, 240, 260])!;
    expect(s).toMatchObject({ n: 4, mean: 230, median: 230, best: 200, worst: 260 });
    expect(s.sd).toBeCloseTo(25.82, 2);
  });
});

describe('random delay', () => {
  it('spans exactly 1–50 s', () => {
    expect(randomDelaySec(() => 0)).toBe(MIN_DELAY_S);
    expect(randomDelaySec(() => 0.999999)).toBeCloseTo(MAX_DELAY_S, 3);
    expect([MIN_DELAY_S, MAX_DELAY_S]).toEqual([1, 50]);
  });
});

describe('detectorConfigFor', () => {
  it('derives the trigger level from calibration and clamps it', () => {
    const model = { classes: { shot: [], cock: [], magazine: [], other: [] }, floor: 60, looMin: 80, nearestOther: 40, quality: 'excellent' as const };
    const cal = { version: 3 as const, model, minPeak: 0.4, meanPeakDbfs: -6, floorDbfs: -60, clipped: false, createdAt: 0 };
    // matching on: trigger ~18 dB below the quietest calibration shot (covers shooting from further away)
    expect(detectorConfigFor('medium', cal, 'normal').absMin).toBeCloseTo(0.048);
    expect(detectorConfigFor('high', { ...cal, minPeak: 0.001 }, 'normal').absMin).toBe(0.002);
    // matching off: every trigger counts, so it stays stricter
    expect(detectorConfigFor('medium', cal, 'off').absMin).toBeCloseTo(0.096);
    expect(detectorConfigFor('low', null, 'off').absMin).toBe(0.08);
  });
});
