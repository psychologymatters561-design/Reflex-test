import { toDb, TONAL_CAPTURE_SHARE, type DetectorEvent, type TransientEvent } from './dsp';
import { BEEP_SEARCH_MS, BLIND_MS, SHOT_TIMEOUT_MS } from './config';
import type { RepOutcome, TimingSource } from '../types';

export interface TickEvent {
  type: 'tick';
  frame: number;
  floor: number;
  level: number;
}

/** Decides whether a captured sound is the user's shot. null = every sharp sound counts. */
export type Judge = (snippet: Float32Array) => { isShot: boolean; score: number };

export interface RepParams {
  /** Frame when this rep started; older events are ignored. */
  startFrame: number;
  /** Frame at which the beep was scheduled to leave the audio graph. */
  beepFrame: number;
  sampleRate: number;
  /** Output + input latency estimate, used only if the mic never hears the beep. */
  fallbackLatencyFrames: number;
  judge: Judge | null;
  /** Called for every sound that was heard but judged not to be a shot. */
  onIgnored?: (score: number) => void;
}

/**
 * One rep: wait → beep → first shot. Fed every detector event, returns the outcome once known.
 *
 * Timing is (shot onset − beep onset), both as heard by the SAME microphone on the SAME
 * sample clock, so speaker latency, mic latency and browser buffering cancel out.
 * Only sounds the judge accepts as shots count, before the beep (false start) or after it.
 */
export class RepTracker {
  ignored = 0;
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

  private judge(ev: TransientEvent): { isShot: boolean; score: number | null } {
    if (!this.p.judge) return { isShot: true, score: null };
    const v = this.p.judge(ev.snippet);
    if (!v.isShot) {
      this.ignored++;
      this.p.onIgnored?.(v.score);
    }
    return v;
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
        // Cocking, handling or music during the wait is ignored; only a real shot is a false start.
        if (!this.judge(ev).isShot) return null;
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
      const v = this.judge(c);
      if (!v.isShot) continue;
      if (dt < BLIND_MS) return this.finish({ kind: 'false-start', offsetMs: dt, timing: this.timing });
      return this.finish({ kind: 'shot', reactionMs: dt, timing: this.timing, confidence: v.score, peakDbfs: toDb(c.peak) });
    }

    if (ev.type === 'tick' && this.ms(ev.frame - ref) > SHOT_TIMEOUT_MS) {
      return this.finish({ kind: 'no-shot', timing: this.timing });
    }
    return null;
  }
}
