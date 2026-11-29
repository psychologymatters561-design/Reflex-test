import { similarity, toDb, TONAL_CAPTURE_SHARE, type DetectorEvent, type TransientEvent } from './dsp';
import { BEEP_SEARCH_MS, BLIND_MS, SHOT_TIMEOUT_MS, STRICT_MIN_CONFIDENCE } from './config';
import type { RepOutcome, TimingSource } from '../types';

export interface TickEvent {
  type: 'tick';
  frame: number;
  floor: number;
  level: number;
}

export interface RepParams {
  /** Frame when this rep started; older events are ignored. */
  startFrame: number;
  /** Frame at which the beep was scheduled to leave the audio graph. */
  beepFrame: number;
  sampleRate: number;
  /** Output + input latency estimate, used only if the mic never hears the beep. */
  fallbackLatencyFrames: number;
  template: number[] | null;
  strictMatch: boolean;
  features: (snippet: Float32Array) => number[];
}

/**
 * One rep: wait → beep → first shot. Fed every detector event, returns the
 * outcome once known.
 *
 * Timing is measured as (shot onset − beep onset), both as heard by the SAME
 * microphone in the SAME sample clock. Speaker latency, mic latency and
 * browser buffering affect both events equally and cancel out.
 */
export class RepTracker {
  rejected = 0;
  private readonly p: RepParams;
  private ref: number | null = null;
  private timing: TimingSource = 'estimated';
  private pending: TransientEvent[] = [];
  private done = false;

  constructor(p: RepParams) {
    this.p = p;
  }

  private ms(frames: number): number {
    return (frames / this.p.sampleRate) * 1000;
  }

  private finish(o: RepOutcome): RepOutcome {
    this.done = true;
    return o;
  }

  handle(ev: DetectorEvent | TickEvent): RepOutcome | null {
    if (this.done) return null;
    const { beepFrame, fallbackLatencyFrames } = this.p;

    if (ev.type === 'tone') {
      if (this.ref === null && ev.frame >= beepFrame && this.ms(ev.frame - beepFrame) <= BEEP_SEARCH_MS) {
        this.ref = ev.frame;
        this.timing = 'acoustic';
      }
    } else if (ev.type === 'transient') {
      if (ev.frame < this.p.startFrame || ev.tonalRatio > TONAL_CAPTURE_SHARE) return null;
      if (ev.frame < beepFrame) {
        return this.finish({
          kind: 'false-start',
          offsetMs: this.ms(ev.frame - (beepFrame + fallbackLatencyFrames)),
          timing: 'estimated'
        });
      }
      this.pending.push(ev);
    } else if (this.ref === null && this.ms(ev.frame - beepFrame) > BEEP_SEARCH_MS) {
      this.ref = beepFrame + fallbackLatencyFrames;
      this.timing = 'estimated';
    }

    if (this.ref === null) return null;
    const ref = this.ref;

    while (this.pending.length > 0) {
      const c = this.pending.shift()!;
      const dt = this.ms(c.frame - ref);
      // The beep's own onset can register as a transient; skip it.
      if (this.timing === 'acoustic' && Math.abs(dt) < 3) continue;
      if (dt < BLIND_MS) return this.finish({ kind: 'false-start', offsetMs: dt, timing: this.timing });
      const confidence = this.p.template
        ? Math.round(Math.max(0, similarity(this.p.features(c.snippet), this.p.template)) * 100)
        : null;
      if (this.p.strictMatch && confidence !== null && confidence < STRICT_MIN_CONFIDENCE) {
        this.rejected++;
        continue;
      }
      return this.finish({ kind: 'shot', reactionMs: dt, timing: this.timing, confidence, peakDbfs: toDb(c.peak) });
    }

    if (ev.type === 'tick' && this.ms(ev.frame - ref) > SHOT_TIMEOUT_MS) {
      return this.finish({ kind: 'no-shot', timing: this.timing });
    }
    return null;
  }
}
