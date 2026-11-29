export interface Player {
  id: string;
  name: string;
  photoDataURL: string;
}

export const POSTURES = {
  'gun-down': { label: 'Gun Down', icon: '↓' },
  standby: { label: 'Standby', icon: '•' },
  'gun-up': { label: 'Gun Up', icon: '↑' },
  'gun-left': { label: 'Gun Left', icon: '←' },
  'gun-right': { label: 'Gun Right', icon: '→' },
  ready: { label: 'Ready Position', icon: '◎' }
} as const;

export type PostureKey = keyof typeof POSTURES;
export type Sensitivity = 'low' | 'medium' | 'high';
/** acoustic = beep and shot both timed from the mic (latency cancels). estimated = beep not heard; latency guessed. */
export type TimingSource = 'acoustic' | 'estimated';

export type RepOutcome =
  | { kind: 'shot'; reactionMs: number; timing: TimingSource; confidence: number | null; peakDbfs: number }
  | { kind: 'false-start'; offsetMs: number; timing: TimingSource }
  | { kind: 'no-shot'; timing: TimingSource };

export interface Shot {
  id: string;
  timestamp: number;
  reactionTimeMs: number;
  confidence: number | null;
  posture: PostureKey;
  playerId: string;
  playerName: string;
  timing: TimingSource;
  peakDbfs: number;
  waitMs: number;
}

export interface FalseStart {
  id: string;
  timestamp: number;
  /** Negative: fired before the beep. 0–100: fired too soon after it to be a reaction. */
  offsetMs: number;
  posture: PostureKey;
  playerId: string;
  playerName: string;
  waitMs: number;
}

export interface CalibrationProfile {
  template: number[];
  minPeak: number;
  meanPeakDbfs: number;
  floorDbfs: number;
  consistency: number;
  shots: number;
  clipped: boolean;
  createdAt: number;
}

export interface SessionSettings {
  sensitivity: Sensitivity;
  strictMatch: boolean;
}

export interface Session {
  id: string;
  mode: 'profiled' | 'quick';
  players: Player[];
  startedAt: number;
  endedAt: number | null;
  shots: Shot[];
  falseStarts: FalseStart[];
  noShots: number;
  settings: SessionSettings & { calibrated: boolean; minDelayS: number; maxDelayS: number };
}

export const QUICK_PLAYER = { id: 'quick', name: 'Quick Test' } as const;

export const uid = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
