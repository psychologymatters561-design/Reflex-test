import { useEffect, useRef, useState } from 'react';
import { audioEngine, micErrorMessage } from '../audio/engine';
import { findPlayer, listenForCommand, voiceSupported } from '../services/voice';
import { primeSpeech } from '../services/speech';
import type { GunProfile, Matching, Player, Sensitivity, SessionSettings } from '../types';
import { Avatar } from './common';

interface SessionControlProps {
  players: Player[];
  guns: GunProfile[];
  activeGunId: string | null;
  onSelectGun: (id: string) => void;
  settings: SessionSettings;
  onSettings: (s: SessionSettings) => void;
  onStart: (mode: 'profiled' | 'quick', player: Player | null, viaVoice: boolean, auto: boolean) => void;
  onCalibrate: (target: 'active' | 'new') => void;
  onEditPlayers: () => void;
  onBack: () => void;
}

const SENSITIVITIES: Sensitivity[] = ['low', 'medium', 'high'];
const MATCHINGS: Array<[Matching, string]> = [
  ['off', 'off'],
  ['normal', 'normal'],
  ['strict', 'strict']
];

export function SessionControl(props: SessionControlProps) {
  const { players, guns, activeGunId, settings, onSettings, onStart } = props;
  const activeGun = guns.find((g) => g.id === activeGunId) ?? null;
  const calibration = activeGun?.profile ?? null;
  const [mode, setMode] = useState<'profiled' | 'quick'>(players.length ? 'profiled' : 'quick');
  const [selectedId, setSelectedId] = useState(players[0]?.id ?? '');
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [message, setMessage] = useState('');
  const stopVoice = useRef<(() => void) | null>(null);

  useEffect(() => () => stopVoice.current?.(), []);

  const selected = players.find((p) => p.id === selectedId) ?? players[0] ?? null;
  const canVoice = voiceSupported();

  const ensureAudio = (): Promise<boolean> =>
    audioEngine.start().then(
      () => true,
      (e) => {
        setMessage(micErrorMessage(e));
        return false;
      }
    );

  const manualStart = async (auto: boolean) => {
    setMessage('');
    primeSpeech();
    if (await ensureAudio()) onStart(mode, mode === 'profiled' ? selected : null, false, auto);
  };

  const voiceStart = () => {
    setMessage('');
    setTranscript('');
    primeSpeech();
    const audioReady = ensureAudio(); // started inside the tap, as browsers require
    setListening(true);
    stopVoice.current = listenForCommand({
      onTranscript: setTranscript,
      onEnd: () => setListening(false),
      onError: (e) => {
        setListening(false);
        setMessage(e === 'not-allowed' ? 'Speech recognition was blocked.' : `Voice error: ${e}`);
      },
      onCommand: (cmd) => {
        setListening(false);
        if (cmd.type === 'end') return setMessage('Say “start session” or “auto mode”.');
        if (cmd.type === 'auto') return void audioReady.then((ok) => ok && onStart(mode, mode === 'profiled' ? selected : null, true, true));
        let player = selected;
        if (cmd.playerName && mode === 'profiled') {
          const match = findPlayer(cmd.playerName, players);
          if (!match) return setMessage(`No profile called “${cmd.playerName}”.`);
          player = match;
        }
        void audioReady.then((ok) => ok && onStart(mode, mode === 'profiled' ? player : null, true, false));
      }
    });
  };

  return (
    <div className="screen">
      <div className="panel">
        <h2>Start Session</h2>

        <div className="segmented">
          <button className={mode === 'profiled' ? 'active' : ''} disabled={!players.length} onClick={() => setMode('profiled')}>
            👥 With Profiles
          </button>
          <button className={mode === 'quick' ? 'active' : ''} onClick={() => setMode('quick')}>
            ⚡ Quick Test
          </button>
        </div>

        {mode === 'profiled' && (
          <section>
            <h3>Shooter</h3>
            <div className="chips">
              {players.map((p) => (
                <button key={p.id} className={`chip ${selected?.id === p.id ? 'active' : ''}`} onClick={() => setSelectedId(p.id)}>
                  <Avatar player={p} size={36} />
                  {p.name}
                </button>
              ))}
              <button className="chip" onClick={props.onEditPlayers}>
                ✎ Edit
              </button>
            </div>
          </section>
        )}

        <section className="gun-card" data-testid="gun-card">
          <h3>Gun</h3>
          {guns.length > 1 && (
            <div className="chips">
              {guns.map((g) => (
                <button key={g.id} className={`chip ${g.id === activeGunId ? 'active' : ''}`} onClick={() => props.onSelectGun(g.id)}>
                  🔫 {g.name}
                </button>
              ))}
            </div>
          )}
          {calibration && activeGun ? (
            <p className="muted small">
              <b>{activeGun.name}</b>: learned {calibration.model.classes.shot.length} shots, {calibration.model.classes.cock.length} cocking,{' '}
              {calibration.model.classes.magazine.length} magazine and {calibration.model.classes.other.length} background sounds. Recognition:{' '}
              <b>{calibration.model.quality}</b>.
            </p>
          ) : (
            <p className="warn">No gun set up: every sharp sound counts as a shot, including cocking and the magazine.</p>
          )}
          <div className="row wrap">
            <button className="btn primary small" onClick={() => props.onCalibrate('active')} data-testid="recalibrate">
              🎯 {calibration ? 'Recalibrate this gun' : 'Set up gun sound'}
            </button>
            {calibration && (
              <button className="btn ghost small" onClick={() => props.onCalibrate('new')}>
                ➕ Add another gun
              </button>
            )}
          </div>
        </section>

        <section>
          <h3>Detection</h3>
          <div className="row wrap">
            <span className="muted">Sensitivity</span>
            <div className="segmented small">
              {SENSITIVITIES.map((s) => (
                <button key={s} className={settings.sensitivity === s ? 'active' : ''} onClick={() => onSettings({ ...settings, sensitivity: s })}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="row wrap">
            <span className="muted">Match my gun</span>
            <div className="segmented small">
              {MATCHINGS.map(([m, label]) => (
                <button
                  key={m}
                  disabled={!calibration && m !== 'off'}
                  className={(calibration ? settings.matching : 'off') === m ? 'active' : ''}
                  onClick={() => onSettings({ ...settings, matching: m })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <p className="muted small">
            Sensitivity sets how quiet a sound may be (raise it if shots from far away are missed). Match my gun: strict ignores
            more borderline sounds.
          </p>
        </section>

        <section className="voice-section">
          <h3>Voice Command</h3>
          <p className="voice-instruction">
            Say <b>“start session”</b> for single reps, <b>“auto mode”</b> for hands-free back-to-back reps
            {mode === 'profiled' && players.length > 1 && (
              <>
                {' '}
                or <b>“start session for {selected?.name}”</b>
              </>
            )}
          </p>
          {canVoice ? (
            <button className="btn voice" onClick={voiceStart} disabled={listening}>
              {listening ? '🎤 Listening…' : '🎙️ Voice command'}
            </button>
          ) : (
            <p className="muted small">Voice commands aren't supported in this browser. Chrome, Edge and Safari support them.</p>
          )}
          {transcript && <div className="transcript">“{transcript}”</div>}
          <p className="muted small">The beep comes at a random moment 1–50 s after the session starts. No countdown is shown.</p>
        </section>

        {message && <p className="error">{message}</p>}

        <button className="btn start" onClick={() => manualStart(false)}>
          ▶ START SESSION
        </button>
        <button className="btn auto-start" onClick={() => manualStart(true)} data-testid="start-auto">
          🔁 AUTO MODE <small>back-to-back, hands-free, until you stop</small>
        </button>
        <div className="actions">
          <button className="btn ghost" onClick={props.onBack}>
            ← Home
          </button>
        </div>
      </div>
    </div>
  );
}
