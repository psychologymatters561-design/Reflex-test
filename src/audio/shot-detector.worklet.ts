/// <reference lib="es2022" />
import { ShotDetector, type DetectorConfig, type DetectorEvent } from './dsp';
import { BEEP_HZ } from './config';

// AudioWorkletGlobalScope globals (not in TypeScript's DOM lib).
declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const TICK_SEC = 0.05;

class ShotDetectorProcessor extends AudioWorkletProcessor {
  private readonly det = new ShotDetector(sampleRate, BEEP_HZ);
  private lastTick = -Infinity;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<{ type: 'config'; config: Partial<DetectorConfig> }>) => {
      if (e.data.type === 'config') this.det.setConfig(e.data.config);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const start = currentFrame;
    const ch = inputs[0]?.[0];
    if (ch) {
      this.det.processBlock(ch, start, (ev: DetectorEvent) =>
        this.port.postMessage(ev, ev.type === 'transient' ? [ev.snippet.buffer] : [])
      );
    }
    if (start - this.lastTick >= sampleRate * TICK_SEC) {
      this.lastTick = start;
      this.port.postMessage({ type: 'tick', frame: start, floor: this.det.floor, level: this.det.recentPeak });
      this.det.recentPeak = 0;
    }
    return true;
  }
}

registerProcessor('shot-detector', ShotDetectorProcessor);
