import type { Player } from '../types';

export type VoiceCommand = { type: 'start'; playerName?: string } | { type: 'auto' } | { type: 'end' };

const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * "stop" / "end session" / "finish"             → end
 * "auto mode" / "start auto" / "automatic"      → auto (hands-free, back-to-back reps)
 * "start session" / "start session for Alex"    → start
 * ("section" is accepted because recognisers often mishear "session".)
 */
export function parseCommand(transcript: string): VoiceCommand | null {
  const t = norm(transcript);
  if (/\b(stop|end|finish)\b/.test(t)) return { type: 'end' };
  if (/\b(auto|automatic|autopilot)\b/.test(t)) return { type: 'auto' };
  const m = t.match(/\bstart( the)? (session|section)\b(?: for ([\p{L}\p{N}' ]+))?/u);
  if (!m) return null;
  const playerName = m[3]?.trim();
  return playerName ? { type: 'start', playerName } : { type: 'start' };
}

export function findPlayer(name: string, players: Player[]): Player | undefined {
  const n = norm(name);
  return (
    players.find((p) => norm(p.name) === n) ??
    players.find((p) => n.startsWith(norm(p.name)) || norm(p.name).startsWith(n)) ??
    players.find((p) => n.includes(norm(p.name)))
  );
}

interface RecognitionResultList {
  length: number;
  [i: number]: { isFinal: boolean; 0: { transcript: string } };
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: RecognitionResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function getCtor(): RecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const voiceSupported = (): boolean => !!getCtor();

export interface ListenOptions {
  onTranscript: (text: string) => void;
  onCommand: (cmd: VoiceCommand) => void;
  onError?: (error: string) => void;
  /** Called when listening stops on its own (silence, error, or after a command). */
  onEnd?: () => void;
  /** Keep listening (restarting after silence) until stopped or a command is heard. */
  keepAlive?: boolean;
  /** Act on partial results too (faster; used for "stop" in auto mode). */
  actOnInterim?: boolean;
}

/** Listens until a command is heard. Returns a stop function. */
export function listenForCommand(opts: ListenOptions): () => void {
  const Ctor = getCtor();
  if (!Ctor) {
    opts.onError?.('not-supported');
    return () => {};
  }
  let stopped = false;
  let rec: Recognition | null = null;

  const begin = () => {
    rec = new Ctor();
    rec.lang = 'en-US';
    rec.continuous = !!opts.keepAlive;
    rec.interimResults = true;
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text = e.results[i][0].transcript;
        opts.onTranscript(text);
        if (!e.results[i].isFinal && !opts.actOnInterim) continue;
        const cmd = parseCommand(text);
        if (cmd && !stopped) {
          stopped = true;
          rec?.abort();
          opts.onCommand(cmd);
          return;
        }
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') stopped = true;
      opts.onError?.(e.error);
    };
    rec.onend = () => {
      if (!stopped && opts.keepAlive) setTimeout(() => !stopped && begin(), 250);
      else opts.onEnd?.();
    };
    rec.start();
  };

  begin();
  return () => {
    stopped = true;
    rec?.abort();
  };
}
