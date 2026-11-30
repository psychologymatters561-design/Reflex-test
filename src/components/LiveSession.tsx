import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { audioEngine, micErrorMessage } from '../audio/engine';
import { AUTO_MAX_MISSES, AUTO_RESET_MS, detectorConfigFor, MATCH_STRICTNESS, randomDelaySec, testOverrides } from '../audio/config';
import { CLASS_LABEL, classify, extractFeatures, teach, type SoundClass, type SoundFeatures } from '../audio/features';
import { RepTracker, type Judge, type Judgement } from '../audio/rep';
import { findPlayer, listenForCommand, voiceSupported } from '../services/voice';
import { keepScreenOn, speak } from '../services/speech';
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
  initialAuto: boolean;
  calibration: CalibrationProfile | null;
  settings: SessionSettings;
  onEnd: (session: Session) => void;
  /** A correction taught during the session updates the gun's sound model. */
  onModelUpdate: (profile: CalibrationProfile) => void;
  onRecalibrate: (session: Session) => void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const spoken = (o: RepOutcome) => (o.kind === 'shot' ? String(Math.round(o.reactionMs)) : o.kind === 'false-start' ? 'False start' : 'No shot');

interface Log {
  shots: Shot[];
  falseStarts: FalseStart[];
  noShots: number;
  timeline: Array<{ id: string; who: string; text: string; kind: RepOutcome['kind'] }>;
}

export function LiveSession(props: LiveSessionProps) {
  const { session, players, initialPlayerId, settings, onEnd } = props;
  const cal = useRef(props.calibration);
  const [phase, setPhase] = useState<'standby' | 'result' | 'reset'>('standby');
  const [auto, setAuto] = useState(props.initialAuto);
  const [last, setLast] = useState<RepOutcome | null>(null);
  const [playerId, setPlayerId] = useState(initialPlayerId);
  const [posture, setPosture] = useState<PostureKey>('standby');
  const [handsFree, setHandsFree] = useState(props.initialHandsFree && voiceSupported());
  const [heard, setHeard] = useState('');
  const [level, setLevel] = useState(0);
  const [resetLeft, setResetLeft] = useState(0);
  const [ignored, setIgnored] = useState<{ count: number; last: Judgement } | null>(null);
  const [taught, setTaught] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [, rerender] = useReducer((x: number) => x + 1, 0);

  const log = useRef<Log>({ shots: [], falseStarts: [], noShots: 0, timeline: [] });
  const rep = useRef<{ tracker: RepTracker; cancel: () => void; waitMs: number } | null>(null);
  /** The finished rep, kept so the user can correct a wrong verdict. */
  const lastRep = useRef<{ tracker: RepTracker; id: string; kind: RepOutcome['kind'] } | null>(null);
  const token = useRef(0);
  const misses = useRef(0);
  const autoRef = useRef(auto);
  const who = useRef({ playerId, posture });
  useEffect(() => {
    who.current = { playerId, posture };
    autoRef.current = auto;
  }, [playerId, posture, auto]);

  useEffect(() => keepScreenOn(), []);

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
      setIgnored(null);
      setTaught('');
      setPhase('standby');
      try {
        await audioEngine.start();
      } catch (e) {
        setError(micErrorMessage(e));
        setPhase('result');
        return;
      }
      if (my !== token.current) return;
      const calibration = cal.current;
      audioEngine.configure(detectorConfigFor(settings.sensitivity, calibration, settings.matching));
      const sr = audioEngine.sampleRate;
      const judge: Judge | null =
        calibration && settings.matching !== 'off'
          ? (snip) => {
              const features = extractFeatures(snip, sr);
              const v = classify(features, calibration.model, MATCH_STRICTNESS[settings.matching as 'normal' | 'strict']);
              return { isShot: v.isShot, score: v.shotScore, label: v.label, features };
            }
          : null;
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
          judge,
          onHeard: (j) => !j.isShot && setIgnored((i) => ({ count: (i?.count ?? 0) + 1, last: j }))
        })
      };
    },
    [cancelRep, settings]
  );

  const finish = useCallback(() => {
    cancelRep();
    window.speechSynthesis?.cancel();
    const L = log.current;
    onEnd({ ...session, auto: session.auto || autoRef.current, shots: L.shots, falseStarts: L.falseStarts, noShots: L.noShots });
  }, [cancelRep, onEnd, session]);

  /** Auto mode: speak the result, give a reset window (listening for "stop"), then go again. */
  const autoCycle = useCallback(
    async (out: RepOutcome) => {
      const my = token.current;
      const alive = () => my === token.current && autoRef.current;
      setPhase('reset');
      misses.current = out.kind === 'no-shot' ? misses.current + 1 : 0;
      if (misses.current >= AUTO_MAX_MISSES) {
        misses.current = 0;
        setAuto(false);
        autoRef.current = false;
        setPhase('result');
        setNotice(`Auto mode paused: no shot in ${AUTO_MAX_MISSES} reps in a row.`);
        await speak('Auto mode paused');
        return;
      }
      await speak(spoken(out));
      if (!alive()) return;
      const endAt = Date.now() + (testOverrides().resetMs ?? AUTO_RESET_MS);
      setResetLeft(Math.ceil((endAt - Date.now()) / 1000));
      let stopVoice = () => {};
      const stopped = await new Promise<boolean>((resolve) => {
        const t = setInterval(() => {
          const left = endAt - Date.now();
          setResetLeft(Math.max(0, Math.ceil(left / 1000)));
          if (left <= 0 || !alive()) {
            clearInterval(t);
            resolve(false);
          }
        }, 200);
        if (voiceSupported()) {
          setHeard('');
          stopVoice = listenForCommand({
            keepAlive: true,
            actOnInterim: true,
            onTranscript: setHeard,
            onCommand: (cmd) => {
              if (cmd.type !== 'end') return;
              clearInterval(t);
              resolve(true);
            }
          });
        }
      });
      stopVoice();
      if (stopped) return latest.current.finish();
      if (my !== token.current) return;
      if (!autoRef.current) return setPhase('result');
      void latest.current.startRep();
    },
    []
  );

  const latest = useRef({ startRep, finish, autoCycle });
  useEffect(() => {
    latest.current = { startRep, finish, autoCycle };
  }, [startRep, finish, autoCycle]);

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
        lastRep.current = { tracker: r.tracker, id: base.id, kind: out.kind };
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
        rerender();
        if (autoRef.current) void latest.current.autoCycle(out);
        else setPhase('result');
      }),
    [playerFor]
  );

  // The session was started by "start session" (or the button): first rep begins immediately.
  useEffect(() => {
    void startRep();
    return cancelRep;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Manual hands-free: between reps, listen for "start session" / "auto mode" / "stop".
  useEffect(() => {
    if (auto || !handsFree || phase !== 'result') return;
    setHeard('');
    return listenForCommand({
      keepAlive: true,
      onTranscript: setHeard,
      onError: (e) => setHeard(`(voice: ${e})`),
      onCommand: (cmd) => {
        if (cmd.type === 'end') return latest.current.finish();
        if (cmd.type === 'auto') {
          setAuto(true);
          autoRef.current = true;
          return void latest.current.startRep();
        }
        const match = cmd.playerName && !isQuick ? findPlayer(cmd.playerName, players) : undefined;
        void latest.current.startRep(match?.id);
      }
    });
  }, [auto, handsFree, phase, isQuick, players]);

  /** Learn one labelled example from the last rep and save it to the gun profile. */
  const learn = (cls: SoundClass, features: SoundFeatures) => {
    if (!cal.current) return;
    cal.current = { ...cal.current, model: teach(cal.current.model, cls, features) };
    props.onModelUpdate(cal.current);
  };

  const dropRecord = (id: string) => {
    const L = log.current;
    L.shots = L.shots.filter((x) => x.id !== id);
    L.falseStarts = L.falseStarts.filter((x) => x.id !== id);
    L.timeline = L.timeline.filter((x) => x.id !== id);
  };

  /** "No shot", but the user did fire: learn the most shot-like sound and record its time. */
  const teachMissedShot = () => {
    const lr = lastRep.current;
    const m = lr?.tracker.likelyMissedShot();
    if (!lr || !m || lr.kind !== 'no-shot') return;
    learn('shot', m.sound.judgement.features);
    const L = log.current;
    const p = playerFor(who.current.playerId);
    L.noShots = Math.max(0, L.noShots - 1);
    const timing = lr.tracker.timingSource;
    L.shots.push({
      id: lr.id,
      timestamp: Date.now(),
      posture: who.current.posture,
      playerId: p.id,
      playerName: p.name,
      waitMs: 0,
      reactionTimeMs: m.reactionMs,
      confidence: m.sound.judgement.score,
      timing,
      peakDbfs: m.sound.judgement.features.peakDb
    });
    L.timeline = L.timeline.map((t) => (t.id === lr.id ? { ...t, kind: 'shot', text: fmtMs(m.reactionMs) } : t));
    lastRep.current = { ...lr, kind: 'shot' };
    setLast({ kind: 'shot', reactionMs: m.reactionMs, timing, confidence: m.sound.judgement.score, peakDbfs: m.sound.judgement.features.peakDb });
    setTaught(`Learned ✓ This sound is now known as your shot. Time recorded: ${fmtMs(m.reactionMs)}.`);
    rerender();
  };

  /** A shot / false start that was really cocking, the magazine or another sound. */
  const teachNotShot = (cls: SoundClass) => {
    const lr = lastRep.current;
    const culprit = lr?.tracker.heard.filter((h) => h.judgement.isShot).at(-1);
    if (!lr || !culprit || (lr.kind !== 'shot' && lr.kind !== 'false-start')) return;
    learn(cls, culprit.judgement.features);
    dropRecord(lr.id);
    lastRep.current = null;
    setLast(null);
    setTaught(`Learned ✓ That was ${CLASS_LABEL[cls]}, not a shot. It won't count next time. This rep was discarded.`);
    rerender();
  };

  const toggleAuto = (on: boolean) => {
    setNotice('');
    setAuto(on);
    autoRef.current = on;
    misses.current = 0;
    if (on && phase === 'result') void startRep();
  };

  const L = log.current;
  const showResult = phase !== 'standby';

  return (
    <div className="screen">
      <div className="panel live">
        <div className="live-header">
          <div className="row">
            <Avatar player={current} size={40} />
            <div>
              <h2>
                {current.name} {auto && <span className="badge" data-testid="auto-badge">AUTO</span>}
              </h2>
              <span className="muted small">
                {plural(L.shots.length, 'shot')} · {plural(L.falseStarts.length, 'false start')}
                {L.noShots ? ` · ${L.noShots} missed` : ''}
              </span>
            </div>
          </div>
          <div className="row">
            <button
              className="btn ghost small"
              onClick={() => {
                cancelRep();
                const L = log.current;
                props.onRecalibrate({ ...session, auto: session.auto || autoRef.current, shots: L.shots, falseStarts: L.falseStarts, noShots: L.noShots });
              }}
              data-testid="live-recalibrate"
            >
              🎯 Recalibrate
            </button>
            {!auto && (
              <button className="btn danger" onClick={finish}>
                ⏹ End session
              </button>
            )}
          </div>
        </div>

        {auto && (
          <button className="btn stop-all" onClick={finish} data-testid="auto-stop">
            ■ STOP <small>(or say “stop” after a rep)</small>
          </button>
        )}

        <div className={`stage ${phase}`} data-testid="stage">
          {phase === 'standby' && (
            <>
              <div className="standby" data-testid="standby">
                STAND BY
              </div>
              <p className="muted">Beep comes at a random moment. React to the sound.</p>
              <LevelMeter level={level} />
              {ignored && (
                <p className="muted small" data-testid="ignored">
                  👂 Heard {CLASS_LABEL[ignored.last.label]} (ignored{ignored.count > 1 ? `, ${ignored.count} sounds so far` : ''})
                </p>
              )}
              {!auto && (
                <button
                  className="btn ghost small"
                  onClick={() => {
                    cancelRep();
                    setPhase('result');
                  }}
                >
                  Cancel rep
                </button>
              )}
            </>
          )}
          {showResult && last?.kind === 'shot' && (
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
              {last.confidence != null && <p className="muted">Matched your gun: {last.confidence}%</p>}
            </>
          )}
          {showResult && last?.kind === 'false-start' && (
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
          {showResult && last?.kind === 'no-shot' && (
            <>
              <div className="result-bad" data-testid="no-shot">
                NO SHOT DETECTED
              </div>
              <p className="muted">Nothing matching your gun within 6 s of the beep. Try higher sensitivity or recalibrate.</p>
            </>
          )}
          {phase === 'result' && !last && <div className="standby idle">Ready</div>}
          {showResult && cal.current && settings.matching !== 'off' && last?.kind === 'no-shot' && lastRep.current?.tracker.likelyMissedShot() && (
            <div className="teach" data-testid="teach-missed">
              <span>Did you fire? It heard a sound it wasn't sure about.</span>
              <button className="btn primary small" onClick={teachMissedShot}>
                💥 Yes, that was my shot: learn it
              </button>
            </div>
          )}
          {showResult && cal.current && settings.matching !== 'off' && (last?.kind === 'shot' || last?.kind === 'false-start') && (
            <div className="teach" data-testid="teach-wrong">
              <span>Wrong sound? It was:</span>
              {(['cock', 'magazine', 'other'] as const).map((c) => (
                <button key={c} className="btn ghost small" onClick={() => teachNotShot(c)}>
                  {CLASS_LABEL[c]}
                </button>
              ))}
            </div>
          )}
          {taught && (
            <p className="ok" data-testid="taught">
              {taught}
            </p>
          )}
          {phase === 'reset' && (
            <p className="reset" data-testid="reset">
              Next rep in {resetLeft}s · reset now{voiceSupported() ? ' · say “stop” to end' : ''}
              {heard && <span className="transcript small"> “{heard}”</span>}
            </p>
          )}
          {notice && <p className="warn">{notice}</p>}
          {error && <p className="error">{error}</p>}
        </div>

        {phase === 'result' && (
          <div className="actions center">
            <button className="btn start" onClick={() => void startRep()}>
              ▶ Next rep
            </button>
          </div>
        )}

        <div className="voice-row">
          <label className="check">
            <input type="checkbox" checked={auto} onChange={(e) => toggleAuto(e.target.checked)} data-testid="auto-toggle" />
            Auto mode: back-to-back reps, hands-free, until you stop
          </label>
          {!auto && voiceSupported() && (
            <label className="check">
              <input type="checkbox" checked={handsFree} onChange={(e) => setHandsFree(e.target.checked)} />
              Hands-free: between reps say “start session”, “auto mode” or “stop”
            </label>
          )}
          {!auto && handsFree && phase === 'result' && <span className="transcript small">{heard ? `“${heard}”` : '🎤 listening…'}</span>}
        </div>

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
