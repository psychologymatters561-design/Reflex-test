import workletUrl from './shot-detector.worklet?worker&url';
import type { DetectorConfig, DetectorEvent } from './dsp';
import type { TickEvent } from './rep';
import { BEEP_HZ, BEEP_MS } from './config';

export type EngineEvent = DetectorEvent | TickEvent;

/** Browsers report processing flags as booleans (newer ones may use strings); null = unknown. */
const flag = (v: unknown): boolean | null => (v == null ? null : typeof v === 'boolean' ? v : v !== 'none' && v !== 'false');

export interface MicInfo {
  label: string;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  sampleRate: number;
  bluetooth: boolean;
}

export interface ScheduledBeep {
  /** AudioContext frame at which the beep leaves the audio graph. */
  frame: number;
  cancel: () => void;
}

/**
 * Owns the single AudioContext, the microphone stream and the detector worklet.
 * Every mic sample is analysed in the audio thread; events come back with
 * sample-frame timestamps on the same clock that schedules the beep.
 */
class AudioEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private starting: Promise<void> | null = null;
  private readonly listeners = new Set<(e: EngineEvent) => void>();

  /** True once the mic and detector are running. */
  get running(): boolean {
    return this.node !== null;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  /** Call from a tap/click handler: browsers only allow audio after a user gesture. */
  start(): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.starting) {
      this.starting = this.init().catch((err) => {
        this.starting = null;
        void this.ctx?.close();
        this.ctx = null;
        throw err;
      });
    }
    return this.starting;
  }

  private async init(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access needs HTTPS (or localhost) and a modern browser.');
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const resumed = ctx.resume(); // started synchronously inside the user gesture
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
    });
    await resumed;
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'shot-detector', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1]
    });
    node.port.onmessage = (e: MessageEvent<EngineEvent>) => this.listeners.forEach((l) => l(e.data));
    const source = ctx.createMediaStreamSource(stream);
    const sink = ctx.createGain();
    sink.gain.value = 0; // keeps the worklet pulled by the graph without playing the mic
    source.connect(node);
    node.connect(sink).connect(ctx.destination);
    this.stream = stream;
    this.source = source;
    this.node = node;
    // Android suspends audio when the screen locks or the app is switched; resume on return.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && ctx.state !== 'running') void ctx.resume();
    });
  }

  /** What the browser actually gave us. Phones sometimes keep processing on despite our request. */
  micInfo(): MicInfo | null {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return null;
    const s = track.getSettings() as MediaTrackSettings & { latency?: number };
    return {
      label: track.label || 'Default microphone',
      echoCancellation: flag(s.echoCancellation),
      noiseSuppression: flag(s.noiseSuppression),
      autoGainControl: flag(s.autoGainControl),
      sampleRate: s.sampleRate ?? this.sampleRate,
      bluetooth: /bluetooth|headset|hands-?free|buds|airpods|\bbt\b/i.test(track.label)
    };
  }

  /** Plays a beep and checks the microphone hears it. Proves timing will be latency-free. */
  testBeep(): Promise<{ heard: boolean; delayMs: number | null }> {
    const beep = this.scheduleBeep(0.3);
    const sr = this.sampleRate;
    return new Promise((resolve) => {
      const off = this.on((ev) => {
        if (ev.type === 'tone' && ev.frame >= beep.frame) {
          off();
          clearTimeout(t);
          resolve({ heard: true, delayMs: ((ev.frame - beep.frame) / sr) * 1000 });
        }
      });
      const t = setTimeout(() => {
        off();
        resolve({ heard: false, delayMs: null });
      }, 1500);
    });
  }

  on(fn: (e: EngineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  configure(cfg: Partial<DetectorConfig>): void {
    this.node?.port.postMessage({ type: 'config', config: cfg });
  }

  nowFrame(): number {
    return Math.round((this.ctx?.currentTime ?? 0) * this.sampleRate);
  }

  /** Speaker + mic latency estimate in frames. Only used when the mic can't hear the beep. */
  latencyFrames(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const settings = this.stream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined;
    const input = typeof settings?.latency === 'number' ? settings.latency : 0.01;
    const output = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    return Math.round((input + output) * ctx.sampleRate);
  }

  /** Schedules the start beep on the audio clock (sample-accurate, unlike setTimeout). */
  scheduleBeep(delaySec: number): ScheduledBeep {
    const ctx = this.ctx;
    if (!ctx || !this.source) throw new Error('Audio engine not started');
    const t = ctx.currentTime + delaySec;
    const dur = BEEP_MS / 1000;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = BEEP_HZ;
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.9, t + 0.002);
    gain.gain.setValueAtTime(0.9, t + dur - 0.005);
    gain.gain.linearRampToValueAtTime(0, t + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.01);
    window.dispatchEvent(new CustomEvent('reflex:beep-scheduled', { detail: { delaySec } }));
    return {
      frame: Math.round(t * ctx.sampleRate),
      cancel: () => {
        try {
          osc.stop();
        } catch {
          /* already stopped */
        }
        osc.disconnect();
        gain.disconnect();
      }
    };
  }
}

export const audioEngine = new AudioEngine();

export function micErrorMessage(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError') return 'Microphone permission denied. Allow it in your browser\'s site settings and try again.';
  if (name === 'NotFoundError') return 'No microphone found.';
  if (name === 'NotReadableError') return 'The microphone is in use by another app.';
  return err instanceof Error ? err.message : 'Could not start the microphone.';
}
