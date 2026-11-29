import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { audioEngine, micErrorMessage } from '../audio/engine';
import { bandFeatures } from '../audio/dsp';
import { detectorConfigFor, randomDelaySec } from '../audio/config';
import { RepTracker } from '../audio/rep';
import { findPlayer, listenForCommand, voiceSupported } from '../services/voice';
import { fmtMs } from '../services/stats';
import {
  POSTURES,
  QUICK_PLAYER,
  uid,
  type CalibrationProfile,
  type FalseStart,
  type Player,
  type PostureKey,
  type RepOutcome,
  type Session,
  type SessionSettings,
  type Shot
} from '../types';
import { Avatar, LevelMeter } from './common';

interface LiveSessionProps {
  session: Session;
  players: Player[];
  initialPlayerId: string;
  initialHandsFree: boolean;
  calibration: CalibrationProfile | null;
  settings: SessionSettings;
  onEnd: (session: Session) => void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

interface Log {
  shots: Shot[];
  falseStarts: FalseStart[];
  noShots: number;
  timeline: Array<{ id: string; who: string; text: string; kind: RepOutcome['kind'] }>;
}

export function LiveSession({ session, players, initialPlayerId, initialHandsFree, calibration, settings, onEnd }: LiveSessionProps) {
  const [phase, setPhase] = useState<'standby' | 'result'>('standby');
  const [last, setLast] = useState<RepOutcome | null>(null);
  const [playerId, setPlayerId] = useState(initialPlayerId);
  const [posture, setPosture] = useState<PostureKey>('standby');
  const [handsFree, setHandsFree] = useState(initialHandsFree && voiceSupported());
  const [heard, setHeard] = useState('');
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const [, rerender] = useReducer((x: number) => x + 1, 0);

  const log = useRef<Log>({ shots: [], falseStarts: [], noShots: 0, timeline: [] });
  const rep = useRef<{ tracker: RepTracker; cancel: () => void; waitMs: number } | null>(null);
  const token = useRef(0);
  const who = useRef({ playerId, posture });
  useEffect(() => {
    who.current = { playerId, posture };
  }, [playerId, posture]);

  const isQuick = session.mode === 'quick';
  const playerFor = useCallback(
    (id: string): { id: string; name: string; photoDataURL?: string } =>
      isQuick ? QUICK_PLAYER : (players.find((p) => p.id === id) ?? players[0] ?? QUICK_PLAYER),
    [isQuick, players]
  );
  const current = playerFor(playerId);

  const cancelRep = useCallback(() => {
    token.current++;
    rep.current?.cancel();
    rep.current = null;
  }, []);

  const startRep = useCallback(
    async (nextPlayerId?: string) => {
      cancelRep();
      const my = token.current;
      if (nextPlayerId) setPlayerId(nextPlayerId);
      setLast(null);
      setError('');
      setPhase('standby');
      try {
        await audioEngine.start();
      } catch (e) {
        setError(micErrorMessage(e));
        setPhase('result');
        return;
      }
      if (my !== token.current) return;
      audioEngine.configure(detectorConfigFor(settings.sensitivity, calibration));
      const sr = audioEngine.sampleRate;
      const delay = randomDelaySec();
      const startFrame = audioEngine.nowFrame();
      const beep = audioEngine.scheduleBeep(delay);
      rep.current = {
        cancel: beep.cancel,
        waitMs: delay * 1000,
        tracker: new RepTracker({
          startFrame,
          beepFrame: beep.frame,
          sampleRate: sr,
          fallbackLatencyFrames: audioEngine.latencyFrames(),
          template: calibration?.template ?? null,
          strictMatch: settings.strictMatch && !!calibration,
          features: (s) => bandFeatures(s, sr)
        })
      };
    },
    [cancelRep, settings, calibration]
  );

  // Feed every detector event to the active rep.
  useEffect(
    () =>
      audioEngine.on((ev) => {
        if (ev.type === 'tick') setLevel(ev.level);
        const r = rep.current;
        if (!r) return;
        const out = r.tracker.handle(ev);
        if (!out) return;
        rep.current = null;
        if (out.kind !== 'shot') r.cancel();
        const p = playerFor(who.current.playerId);
        const base = {
          id: uid('rep'),
          timestamp: Date.now(),
          posture: who.current.posture,
          playerId: p.id,
          playerName: p.name,
          waitMs: Math.round(r.waitMs)
        };
        const L = log.current;
        if (out.kind === 'shot') {
          L.shots.push({ ...base, reactionTimeMs: out.reactionMs, confidence: out.confidence, timing: out.timing, peakDbfs: out.peakDbfs });
          L.timeline.unshift({ id: base.id, who: p.name, kind: out.kind, text: fmtMs(out.reactionMs) });
        } else if (out.kind === 'false-start') {
          L.falseStarts.push({ ...base, offsetMs: out.offsetMs });
          L.timeline.unshift({ id: base.id, who: p.name, kind: out.kind, text: 'false start' });
        } else {
          L.noShots++;
          L.timeline.unshift({ id: base.id, who: p.name, kind: out.kind, text: 'no shot' });
        }
        setLast(out);
        setPhase('result');
        rerender();
      }),
    [playerFor]
  );

  // The session was started by "start session" (or the button): first rep begins immediately.
  useEffect(() => {
    void startRep();
    return cancelRep;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = useCallback(() => {
    cancelRep();
    const L = log.current;
    onEnd({ ...session, shots: L.shots, falseStarts: L.falseStarts, noShots: L.noShots });
  }, [cancelRep, onEnd, session]);

  const latest = useRef({ startRep, finish });
  useEffect(() => {
    latest.current = { startRep, finish };
  }, [startRep, finish]);

  // Hands-free: between reps, listen for "start session" / "end session".
  useEffect(() => {
    if (!handsFree || phase !== 'result') return;
    setHeard('');
    return listenForCommand({
      keepAlive: true,
      onTranscript: setHeard,
      onError: (e) => setHeard(`(voice: ${e})`),
      onCommand: (cmd) => {
        if (cmd.type === 'end') return latest.current.finish();
        const match = cmd.playerName && !isQuick ? findPlayer(cmd.playerName, players) : undefined;
        void latest.current.startRep(match?.id);
      }
    });
  }, [handsFree, phase, isQuick, players]);

  const L = log.current;

  return (
    <div className="screen">
      <div className="panel live">
        <div className="live-header">
          <div className="row">
            <Avatar player={current} size={40} />
            <div>
              <h2>{current.name}</h2>
              <span className="muted small">
                {plural(L.shots.length, 'shot')} · {plural(L.falseStarts.length, 'false start')}
                {L.noShots ? ` · ${L.noShots} missed` : ''}
              </span>
            </div>
          </div>
          <button className="btn danger" onClick={finish}>
            ⏹ End session
          </button>
        </div>

        <div className={`stage ${phase}`} data-testid="stage">
          {phase === 'standby' && (
            <>
              <div className="standby" data-testid="standby">
                STAND BY
              </div>
              <p className="muted">Beep comes at a random moment. React to the sound.</p>
              <LevelMeter level={level} />
              <button className="btn ghost small" onClick={() => { cancelRep(); setPhase('result'); }}>
                Cancel rep
              </button>
            </>
          )}
          {phase === 'result' && last?.kind === 'shot' && (
            <>
              <div className="result-time" data-testid="rep-result-ms" data-ms={last.reactionMs.toFixed(2)}>
                {Math.round(last.reactionMs)}
                <small> ms</small>
              </div>
              <p className={last.timing === 'acoustic' ? 'ok' : 'warn'} data-testid="rep-timing" data-timing={last.timing}>
                {last.timing === 'acoustic'
                  ? '🎧 Beep and shot both timed by the microphone (latency-free)'
                  : '⚠ The mic didn’t hear the beep (headphones? volume low?), so device latency was estimated'}
              </p>
              {last.confidence != null && <p className="muted">Sound match: {last.confidence}%</p>}
            </>
          )}
          {phase === 'result' && last?.kind === 'false-start' && (
            <>
              <div className="result-bad" data-testid="false-start">
                FALSE START
              </div>
              <p className="muted">
                {last.offsetMs < 0
                  ? `You fired about ${Math.round(-last.offsetMs)} ms before the beep.`
                  : `You fired ${Math.round(last.offsetMs)} ms after the beep. Under 100 ms is anticipation, not reaction.`}
              </p>
            </>
          )}
          {phase === 'result' && last?.kind === 'no-shot' && (
            <>
              <div className="result-bad" data-testid="no-shot">
                NO SHOT DETECTED
              </div>
              <p className="muted">Nothing loud enough within 6 s of the beep. Try higher sensitivity or move the device closer.</p>
            </>
          )}
          {phase === 'result' && !last && <div className="standby idle">Ready</div>}
          {error && <p className="error">{error}</p>}
        </div>

        {phase === 'result' && (
          <div className="actions center">
            <button className="btn start" onClick={() => void startRep()}>
              ▶ Next rep
            </button>
          </div>
        )}

        {voiceSupported() && (
          <div className="voice-row">
            <label className="check">
              <input type="checkbox" checked={handsFree} onChange={(e) => setHandsFree(e.target.checked)} />
              Hands-free: between reps say “start session” or “end session”
            </label>
            {handsFree && phase === 'result' && <span className="transcript small">{heard ? `“${heard}”` : '🎤 listening…'}</span>}
          </div>
        )}

        {!isQuick && players.length > 1 && (
          <section>
            <h3>Shooter for next rep</h3>
            <div className="chips">
              {players.map((p) => (
                <button key={p.id} disabled={phase === 'standby'} className={`chip ${playerId === p.id ? 'active' : ''}`} onClick={() => setPlayerId(p.id)}>
                  <Avatar player={p} size={28} />
                  {p.name}
                </button>
              ))}
            </div>
          </section>
        )}

        <section>
          <h3>Starting position (tag)</h3>
          <div className="chips">
            {(Object.keys(POSTURES) as PostureKey[]).map((k) => (
              <button key={k} className={`chip ${posture === k ? 'active' : ''}`} onClick={() => setPosture(k)}>
                <span className="posture-icon">{POSTURES[k].icon}</span>
                {POSTURES[k].label}
              </button>
            ))}
          </div>
        </section>

        {L.timeline.length > 0 && (
          <section>
            <h3>This session</h3>
            <ul className="timeline">
              {L.timeline.slice(0, 12).map((t) => (
                <li key={t.id} className={t.kind}>
                  <span>{t.who}</span>
                  <b>{t.text}</b>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
