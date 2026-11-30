import { useEffect, useRef, useState } from 'react';
import { audioEngine, micErrorMessage, type MicInfo } from '../audio/engine';
import { TONAL_CAPTURE_SHARE } from '../audio/dsp';
import { CALIBRATION_OTHERS_CONFIG, CALIBRATION_SHOTS_CONFIG, detectorConfigFor, MATCH_STRICTNESS } from '../audio/config';
import {
  CLASS_LABEL,
  classify,
  emptyClasses,
  extractFeatures,
  pickShots,
  type SoundClass,
  type SoundFeatures,
  type Verdict
} from '../audio/features';
import { summarizeCalibration } from '../audio/calibration';
import type { CalibrationProfile, GunProfile, SessionSettings } from '../types';
import { LevelMeter } from './common';

interface Props {
  gun: GunProfile | null;
  settings: SessionSettings;
  onDone: (profile: CalibrationProfile | null, name: string) => void;
  onBack: () => void;
}

type CaptureStep = 'other' | 'cock' | 'magazine' | 'shot';
type Step = 'check' | CaptureStep | 'review' | 'error';

const STEPS: Record<CaptureStep, { n: number; title: string; text: string; seconds: number; target: number; optional: boolean }> = {
  other: {
    n: 1,
    title: 'Background sounds',
    text: 'Talk, move around, play your usual music. Don’t touch the gun.',
    seconds: 8,
    target: 0,
    optional: true
  },
  cock: { n: 2, title: 'Cocking', text: 'Cock / rack the gun 3 times, about a second apart. Don’t fire.', seconds: 15, target: 3, optional: true },
  magazine: { n: 3, title: 'Magazine', text: 'Insert and remove the magazine 3 times. Don’t fire.', seconds: 15, target: 3, optional: true },
  shot: {
    n: 4,
    title: 'Your shots',
    text: 'Stand where you will shoot from (e.g. 5 ft / 1.5 m from the phone) and fire 5 shots. Cocking between shots is fine.',
    seconds: 60,
    target: 5,
    optional: false
  }
};
const ORDER: CaptureStep[] = ['other', 'cock', 'magazine', 'shot'];
const MIN_SHOTS = 3;

const QUALITY_TEXT = {
  excellent: ['Excellent', 'Your shot sounds clearly different from cocking, the magazine and background noise.'],
  good: ['Good', 'Shots and other sounds separate well.'],
  weak: ['Weak', 'Some recorded sounds are close to your shot. Try Strict matching, redo the shots from your real shooting spot, or teach it from mistakes during sessions.'],
  untested: ['Not tested', 'You skipped the cocking/magazine/background steps, so it can’t tell them apart yet. Start over and include them for best results.']
} as const;

const Flag = ({ ok, children }: { ok: boolean | null; children: React.ReactNode }) => (
  <li className={ok === false ? 'warn' : ok ? 'ok' : 'muted'}>
    {ok === false ? '⚠' : ok ? '✓' : '·'} {children}
  </li>
);

export function GunSoundCalibration({ gun, settings, onDone, onBack }: Props) {
  const [step, setStep] = useState<Step>(gun ? 'review' : 'check');
  const [name, setName] = useState(gun?.name ?? 'My gun');
  const [profile, setProfile] = useState<CalibrationProfile | null>(gun?.profile ?? null);
  const [mic, setMic] = useState<MicInfo | null>(audioEngine.micInfo());
  const [beepCheck, setBeepCheck] = useState<{ heard: boolean; delayMs: number | null } | 'testing' | null>(null);
  const [discarded, setDiscarded] = useState(0);
  const [count, setCount] = useState(0);
  const [level, setLevel] = useState(0);
  const [floorDb, setFloorDb] = useState<number | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState('');
  const [tests, setTests] = useState<Array<Verdict & { id: number }>>([]);
  const stopRef = useRef<(() => void) | null>(null);
  const heard = useRef<Record<SoundClass, SoundFeatures[]>>(emptyClasses());
  const floor = useRef(1e-4);

  useEffect(() => () => stopRef.current?.(), []);

  // Level meter + background level whenever the mic is on.
  useEffect(() => {
    if (!mic) return;
    return audioEngine.on((ev) => {
      if (ev.type !== 'tick') return;
      setLevel(ev.level);
      if (step === 'check' || step === 'other') {
        floor.current = ev.floor;
        setFloorDb(20 * Math.log10(Math.max(ev.floor, 1e-9)));
      }
    });
  }, [mic, step]);

  const micOn = async (): Promise<boolean> => {
    setError('');
    try {
      await audioEngine.start();
      setMic(audioEngine.micInfo());
      return true;
    } catch (e) {
      setError(micErrorMessage(e));
      return false;
    }
  };

  const runBeepTest = async () => {
    if (!(await micOn())) return;
    setBeepCheck('testing');
    setBeepCheck(await audioEngine.testBeep());
  };

  const capture = (s: CaptureStep) => {
    stopRef.current?.();
    heard.current[s] = [];
    setCount(0);
    setStep(s);
    audioEngine.configure(s === 'shot' ? CALIBRATION_SHOTS_CONFIG : CALIBRATION_OTHERS_CONFIG);
    const sr = audioEngine.sampleRate;
    const endAt = Date.now() + STEPS[s].seconds * 1000;
    let done = false;
    const finish = (advance: boolean) => {
      if (done) return;
      done = true;
      off();
      clearInterval(timer);
      stopRef.current = null;
      if (advance) next(s);
    };
    const negatives = () => [...heard.current.cock, ...heard.current.magazine, ...heard.current.other];
    const off = audioEngine.on((ev) => {
      if (ev.type !== 'transient' || ev.tonalRatio > TONAL_CAPTURE_SHARE) return;
      const f = extractFeatures(ev.snippet, sr);
      const list = heard.current[s];
      if (list.length < 60) list.push(f);
      const n = s === 'shot' ? pickShots(list, negatives()).length : list.length;
      setCount(n);
      if (s === 'shot' && n >= STEPS.shot.target) finish(true);
    });
    const timer = setInterval(() => {
      const left = endAt - Date.now();
      setRemaining(Math.max(0, Math.ceil(left / 1000)));
      if (left <= 0) finish(true);
    }, 200);
    stopRef.current = () => finish(false);
  };

  const next = (s: CaptureStep) => {
    const i = ORDER.indexOf(s);
    if (i < ORDER.length - 1) return capture(ORDER[i + 1]);
    const r = summarizeCalibration(heard.current, floor.current);
    const n = r?.profile.model.classes.shot.length ?? 0;
    if (!r || n < MIN_SHOTS) {
      setError(
        `Only ${n} shot(s) recognised; at least ${MIN_SHOTS} are needed. ` +
          'Make sure the phone’s own mic faces you (not covered, no Bluetooth headset), raise Sensitivity, then redo the shots.'
      );
      setStep('error');
      return;
    }
    setProfile(r.profile);
    setDiscarded(r.discarded);
    setTests([]);
    setStep('review');
  };

  const skip = (s: CaptureStep) => {
    stopRef.current?.();
    heard.current[s] = [];
    next(s);
  };

  const startOver = async () => {
    if (!(await micOn())) return;
    heard.current = emptyClasses();
    capture('other');
  };

  const redoShots = async () => {
    if (!(await micOn())) return;
    if (profile && heard.current.shot.length === 0) {
      // Recalibrating an existing gun: keep its learned non-shot sounds.
      const c = profile.model.classes;
      heard.current = { shot: [], cock: [...c.cock], magazine: [...c.magazine], other: [...c.other] };
    }
    capture('shot');
  };

  // Review: live test panel, every sound judged exactly as in a session.
  useEffect(() => {
    if (step !== 'review' || !profile || !mic) return;
    let id = 0;
    audioEngine.configure(detectorConfigFor(settings.sensitivity, profile, 'normal'));
    const strict = MATCH_STRICTNESS[settings.matching === 'strict' ? 'strict' : 'normal'];
    const sr = audioEngine.sampleRate;
    return audioEngine.on((ev) => {
      if (ev.type === 'transient' && ev.tonalRatio <= TONAL_CAPTURE_SHARE) {
        const v = classify(extractFeatures(ev.snippet, sr), profile.model, strict);
        setTests((t) => [{ ...v, id: ++id }, ...t].slice(0, 6));
      }
    });
  }, [step, profile, settings, mic]);

  const m = profile?.model;
  const snr = profile ? profile.meanPeakDbfs - profile.floorDbfs : 0;
  const cfg = step in STEPS ? STEPS[step as CaptureStep] : null;

  return (
    <div className="screen">
      <div className="panel">
        <h2>🎯 Gun sound setup</h2>

        {step === 'check' && (
          <div data-testid="calib-check">
            <p className="muted">
              The app learns 4 kinds of sound, so it can tell your shot apart from everything else:
              background, cocking, the magazine, and your shots. It takes about a minute. First, a quick check of your phone.
            </p>
            <label className="field">
              Gun name
              <input type="text" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} aria-label="Gun name" />
            </label>
            {!mic ? (
              <button className="btn primary" onClick={micOn}>
                🎙️ Turn on microphone
              </button>
            ) : (
              <>
                <ul className="checks" data-testid="mic-check">
                  <Flag ok={!mic.bluetooth}>
                    Mic: {mic.label}
                    {mic.bluetooth && ' (Bluetooth/headset: disconnect it, the phone’s own mic must hear the gun and the beep)'}
                  </Flag>
                  <Flag ok={mic.noiseSuppression === null ? null : !mic.noiseSuppression}>
                    Noise suppression {mic.noiseSuppression ? 'ON: the phone is filtering sharp sounds. Turn off “voice focus / noise reduction” in Android sound settings' : 'off'}
                  </Flag>
                  <Flag ok={mic.echoCancellation === null ? null : !mic.echoCancellation}>
                    Echo cancellation {mic.echoCancellation ? 'ON: it can erase the beep from the mic' : 'off'}
                  </Flag>
                  <Flag ok={mic.autoGainControl === null ? null : !mic.autoGainControl}>
                    Auto gain {mic.autoGainControl ? 'ON (works, but levels will drift)' : 'off'}
                  </Flag>
                  <Flag ok={floorDb === null ? null : floorDb < -45}>
                    Background level {floorDb === null ? '…' : `${floorDb.toFixed(0)} dBFS${floorDb >= -45 ? ' (noisy: recognition still works, but quieter is better)' : ''}`}
                  </Flag>
                  {beepCheck && beepCheck !== 'testing' && (
                    <Flag ok={beepCheck.heard}>
                      {beepCheck.heard
                        ? `The mic heard the beep (after ${Math.round(beepCheck.delayMs!)} ms of phone delay, which the app cancels out)`
                        : 'The mic did NOT hear the beep: turn the media volume up and don’t use headphones or a Bluetooth speaker'}
                    </Flag>
                  )}
                </ul>
                <LevelMeter level={level} />
                <button className="btn ghost small" onClick={runBeepTest} disabled={beepCheck === 'testing'} data-testid="test-beep">
                  🔊 {beepCheck === 'testing' ? 'Listening…' : 'Test beep'}
                </button>
              </>
            )}
            {error && <p className="error">{error}</p>}
          </div>
        )}

        {cfg && (
          <div className="calib-live" data-testid={`calib-${step}`}>
            <p className="step-label">
              Step {cfg.n} of 4 · {cfg.title}
            </p>
            <p className="instruction">{cfg.text}</p>
            <div className="big-count">{step === 'shot' ? `${count}/${cfg.target}` : `${count}`}</div>
            <p className="muted">
              {step === 'shot' ? 'shots recognised' : 'sounds learned'} · {remaining}s left
            </p>
            <LevelMeter level={level} />
            <div className="actions center">
              {cfg.optional && (
                <button className="btn ghost small" onClick={() => skip(step as CaptureStep)}>
                  Skip
                </button>
              )}
              <button className="btn ghost small" onClick={() => capture(step as CaptureStep)}>
                ↻ Redo step
              </button>
              {(cfg.optional ? count > 0 : count >= MIN_SHOTS) && (
                <button className="btn primary small" onClick={() => (stopRef.current?.(), next(step as CaptureStep))}>
                  Next →
                </button>
              )}
            </div>
          </div>
        )}

        {step === 'error' && <p className="error">{error}</p>}

        {step === 'review' && profile && m && (
          <div className="calib-results" data-testid="calib-done">
            <label className="field">
              Gun name
              <input type="text" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} aria-label="Gun name" />
            </label>
            <div className={`quality q-${m.quality}`} data-testid="calib-quality">
              <b>Recognition: {QUALITY_TEXT[m.quality][0]}</b>
              <span>{QUALITY_TEXT[m.quality][1]}</span>
            </div>
            <div className="stat-grid">
              <div className="stat">
                <span>💥 Shots learned</span>
                <b>{m.classes.shot.length}</b>
              </div>
              <div className="stat">
                <span>🔫 Cocking</span>
                <b>{m.classes.cock.length}</b>
              </div>
              <div className="stat">
                <span>📥 Magazine</span>
                <b>{m.classes.magazine.length}</b>
              </div>
              <div className="stat">
                <span>🎵 Background</span>
                <b>{m.classes.other.length}</b>
              </div>
              <div className="stat">
                <span>Shot vs background</span>
                <b>{snr.toFixed(0)} dB</b>
              </div>
            </div>
            {discarded > 0 && <p className="muted small">{discarded} sound(s) during the shooting step were cocking/handling, not shots, and were left out.</p>}
            {profile.clipped && <p className="warn">The mic overloaded (clipped) on your shots. It still works, but it’s cleaner if the phone is a bit further away.</p>}
            {snr < 15 && <p className="warn">Shots are only {snr.toFixed(0)} dB above the background. Move the phone closer or find a quieter spot.</p>}

            <h4>Test it: fire, cock, change the magazine, play music, and watch what it hears</h4>
            {!mic && (
              <button className="btn ghost small" onClick={micOn}>
                🎙️ Turn on mic to test
              </button>
            )}
            <ul className="tests" data-testid="calib-tests">
              {tests.length === 0 && <li className="muted">Waiting for a sound…</li>}
              {tests.map((t) => (
                <li key={t.id} className={t.isShot ? 'ok' : 'no'}>
                  <b>{t.isShot ? '✅ SHOT' : CLASS_LABEL[t.label]}</b>
                  <span>shot match {t.shotScore}%</span>
                </li>
              ))}
            </ul>
            {mic && <LevelMeter level={level} />}
            {error && <p className="error">{error}</p>}
          </div>
        )}

        <div className="actions">
          <button className="btn ghost" onClick={onBack}>
            ← Back
          </button>
          {step === 'check' && (
            <>
              <button className="btn ghost" onClick={() => onDone(null, name)}>
                Skip setup
              </button>
              <button className="btn primary" onClick={startOver} data-testid="calib-start">
                Start learning →
              </button>
            </>
          )}
          {step === 'error' && (
            <>
              <button className="btn ghost" onClick={startOver}>
                ↻ Start over
              </button>
              <button className="btn primary" onClick={redoShots}>
                ↻ Redo shots
              </button>
            </>
          )}
          {step === 'review' && (
            <>
              <button className="btn ghost" onClick={() => setStep('check')}>
                ↻ Start over
              </button>
              <button className="btn ghost" onClick={redoShots}>
                ↻ Redo shots only
              </button>
              <button className="btn primary" onClick={() => onDone(profile, name.trim() || 'My gun')}>
                Save gun ✓
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
