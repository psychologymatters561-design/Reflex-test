import { useEffect, useRef, useState } from 'react';
import { audioEngine, micErrorMessage } from '../audio/engine';
import { TONAL_CAPTURE_SHARE } from '../audio/dsp';
import { CALIBRATION_CONFIG, CALIBRATION_OTHERS_CONFIG, detectorConfigFor, MATCH_STRICTNESS } from '../audio/config';
import { classify, extractFeatures, pickShots, thirdOctaveEdges, type SoundFeatures, type Verdict } from '../audio/features';
import { summarizeCalibration } from '../audio/calibration';
import type { CalibrationProfile, SessionSettings } from '../types';
import { LevelMeter } from './common';

const TARGET_SHOTS = 5;
const MIN_SHOTS = 3;
const SHOTS_WINDOW_MS = 45000;
const OTHERS_WINDOW_MS = 12000;

interface Props {
  calibration: CalibrationProfile | null;
  settings: SessionSettings;
  onDone: (c: CalibrationProfile | null) => void;
  onBack: () => void;
}

type Step = 'intro' | 'others' | 'shots' | 'review' | 'error';

const QUALITY_TEXT = {
  excellent: ['Excellent', 'Your shot sounds clearly different from cocking and background noise.'],
  good: ['Good', 'Shots and other sounds separate well.'],
  weak: ['Weak', 'Some recorded sounds are close to your shot. Use Strict matching, or record again a bit further from the device.'],
  untested: ['Not tested', 'You skipped step 1, so it hasn’t learned what to ignore. Recalibrate and include cocking sounds for best results.']
} as const;

export function GunSoundCalibration({ calibration, settings, onDone, onBack }: Props) {
  const [step, setStep] = useState<Step>(calibration ? 'review' : 'intro');
  const [profile, setProfile] = useState<CalibrationProfile | null>(calibration);
  const [discarded, setDiscarded] = useState(0);
  const [othersCount, setOthersCount] = useState(0);
  const [shotCount, setShotCount] = useState(0);
  const [level, setLevel] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState('');
  const [tests, setTests] = useState<Array<Verdict & { id: number }>>([]);
  const [micOn, setMicOn] = useState(audioEngine.running);
  const stopRef = useRef<(() => void) | null>(null);
  const others = useRef<SoundFeatures[]>([]);
  const heard = useRef<SoundFeatures[]>([]);
  const floor = useRef(1e-4);

  useEffect(() => () => stopRef.current?.(), []);

  /** Listens for sharp sounds for up to `ms`, calling onSound for each. */
  const listen = (ms: number, onSound: (f: SoundFeatures) => boolean | void, onEnd: () => void) => {
    stopRef.current?.();
    const sr = audioEngine.sampleRate;
    const endAt = Date.now() + ms;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      off();
      clearInterval(timer);
      stopRef.current = null;
      onEnd();
    };
    const off = audioEngine.on((ev) => {
      if (ev.type === 'tick') setLevel(ev.level);
      else if (ev.type === 'transient' && ev.tonalRatio <= TONAL_CAPTURE_SHARE) {
        if (onSound(extractFeatures(ev.snippet, sr)) === true) finish();
      }
    });
    const timer = setInterval(() => {
      const left = endAt - Date.now();
      setRemaining(Math.max(0, Math.ceil(left / 1000)));
      if (left <= 0) finish();
    }, 200);
    stopRef.current = finish;
  };

  const startOthers = async () => {
    setError('');
    try {
      await audioEngine.start();
    } catch (e) {
      setError(micErrorMessage(e));
      setStep('error');
      return;
    }
    setMicOn(true);
    audioEngine.configure(CALIBRATION_OTHERS_CONFIG);
    others.current = [];
    setOthersCount(0);
    setStep('others');
    listen(
      OTHERS_WINDOW_MS,
      (f) => {
        if (others.current.length < 60) others.current.push(f);
        setOthersCount(others.current.length);
      },
      () => startShots()
    );
  };

  const startShots = () => {
    audioEngine.configure(CALIBRATION_CONFIG);
    heard.current = [];
    setShotCount(0);
    setStep('shots');
    const before = audioEngine.on((ev) => ev.type === 'tick' && heard.current.length === 0 && (floor.current = ev.floor));
    listen(
      SHOTS_WINDOW_MS,
      (f) => {
        heard.current.push(f);
        const n = pickShots(heard.current, others.current).length;
        setShotCount(n);
        return n >= TARGET_SHOTS;
      },
      () => {
        before();
        finishCalibration();
      }
    );
  };

  const finishCalibration = () => {
    const r = summarizeCalibration(heard.current, others.current, floor.current);
    if (!r || r.profile.model.shots.length < MIN_SHOTS) {
      setError(
        r
          ? `Only ${r.profile.model.shots.length} shot(s) recognised; at least ${MIN_SHOTS} are needed. Fire closer to the device, or check the mic isn't covered.`
          : 'No shot was heard. Fire closer to the device and check the mic is not muted.'
      );
      setStep('error');
      return;
    }
    setProfile(r.profile);
    setDiscarded(r.discarded);
    setTests([]);
    setStep('review');
  };

  // Review step: live test panel. Every sound is judged exactly as in a session.
  useEffect(() => {
    if (step !== 'review' || !profile || !micOn) return;
    let id = 0;
    audioEngine.configure(detectorConfigFor(settings.sensitivity, profile));
    const strict = MATCH_STRICTNESS[settings.matching === 'strict' ? 'strict' : 'normal'];
    const sr = audioEngine.sampleRate;
    return audioEngine.on((ev) => {
      if (ev.type === 'tick') setLevel(ev.level);
      else if (ev.type === 'transient' && ev.tonalRatio <= TONAL_CAPTURE_SHARE) {
        const v = classify(extractFeatures(ev.snippet, sr), profile.model, strict);
        setTests((t) => [{ ...v, id: ++id }, ...t].slice(0, 6));
      }
    });
  }, [step, profile, settings, micOn]);

  const m = profile?.model;
  const snr = profile ? profile.meanPeakDbfs - profile.floorDbfs : 0;
  const edges = thirdOctaveEdges(audioEngine.sampleRate);
  const tpl = m ? m.shots[0].spec.map((_, i) => m.shots.reduce((s, x) => s + x.spec[i], 0) / m.shots.length) : [];
  const lo = Math.min(...tpl);
  const hi = Math.max(...tpl);

  return (
    <div className="screen">
      <div className="panel">
        <h2>Teach it your gun</h2>

        {step === 'intro' && (
          <>
            <p className="muted">
              Two short steps, with the device where it will sit during sessions (about 1–2 m away).
            </p>
            <ol className="steps">
              <li>
                <b>What is NOT a shot</b> ({OTHERS_WINDOW_MS / 1000} s): cock / rack the gun several times, handle it, talk,
                play your usual music. <b>Don't fire.</b>
              </li>
              <li>
                <b>Your shots</b>: fire {TARGET_SHOTS} shots. Cocking between shots is fine.
              </li>
            </ol>
          </>
        )}

        {step === 'others' && (
          <div className="calib-live" data-testid="calib-others">
            <p className="step-label">Step 1 of 2 · don't fire</p>
            <div className="big-count">{remaining}s</div>
            <p>Cock, rack, handle the gun, talk, play music…</p>
            <p className="muted">{othersCount} sounds learned</p>
            <LevelMeter level={level} />
            <button className="btn ghost small" onClick={() => stopRef.current?.()}>
              Done, go to step 2 →
            </button>
          </div>
        )}

        {step === 'shots' && (
          <div className="calib-live" data-testid="calib-listening">
            <p className="step-label">Step 2 of 2 · fire {TARGET_SHOTS} shots</p>
            <div className="big-count">
              {shotCount}/{TARGET_SHOTS}
            </div>
            <p>Fire now… ({remaining}s)</p>
            <LevelMeter level={level} />
            {shotCount >= MIN_SHOTS && (
              <button className="btn ghost small" onClick={() => stopRef.current?.()}>
                Finish with {shotCount} shots
              </button>
            )}
          </div>
        )}

        {step === 'error' && <p className="error">{error}</p>}

        {step === 'review' && profile && m && (
          <div className="calib-results" data-testid="calib-done">
            <div className={`quality q-${m.quality}`} data-testid="calib-quality">
              <b>Recognition: {QUALITY_TEXT[m.quality][0]}</b>
              <span>{QUALITY_TEXT[m.quality][1]}</span>
            </div>
            <div className="stat-grid">
              <div className="stat">
                <span>Shots learned</span>
                <b>{m.shots.length}</b>
              </div>
              <div className="stat">
                <span>Other sounds learned</span>
                <b>{m.others.length}</b>
              </div>
              <div className="stat">
                <span>Match needed</span>
                <b>{Math.round(m.threshold)}%</b>
              </div>
              <div className="stat">
                <span>Avg shot peak</span>
                <b>{profile.meanPeakDbfs.toFixed(0)} dBFS</b>
              </div>
              <div className="stat">
                <span>Shot vs background</span>
                <b>{snr.toFixed(0)} dB</b>
              </div>
            </div>
            {discarded > 0 && <p className="muted small">{discarded} quieter sound(s) while shooting were treated as cocking/handling, not shots.</p>}
            {profile.clipped && <p className="warn">The mic overloaded (clipped). Moving the device a bit further away gives a cleaner fingerprint.</p>}
            {snr < 20 && <p className="warn">Shots are only {snr.toFixed(0)} dB above the background. Move closer or find a quieter spot.</p>}

            <h4>Test it: fire, cock, clap, play music, and watch the verdicts</h4>
            {!micOn && (
              <button
                className="btn ghost small"
                onClick={() => audioEngine.start().then(() => setMicOn(true), (e) => setError(micErrorMessage(e)))}
              >
                🎙️ Turn on mic to test
              </button>
            )}
            {error && <p className="error">{error}</p>}
            <ul className="tests" data-testid="calib-tests">
              {tests.length === 0 && <li className="muted">Waiting for a sound…</li>}
              {tests.map((t) => (
                <li key={t.id} className={t.isShot ? 'ok' : 'no'}>
                  <b>{t.isShot ? '✅ SHOT' : '❌ ignored'}</b>
                  <span>
                    shot match {t.shotScore}%{m.others.length ? ` · other ${t.otherScore}%` : ''}
                  </span>
                </li>
              ))}
            </ul>
            <LevelMeter level={level} />

            <h4>Shot fingerprint</h4>
            <div className="bands">
              {tpl.map((v, i) => (
                <div key={i} className="band">
                  <div className="band-bar" style={{ height: `${hi > lo ? 10 + ((v - lo) / (hi - lo)) * 90 : 50}%` }} />
                  <span>{i % 2 ? '' : edges[i] >= 1000 ? `${(edges[i] / 1000).toFixed(edges[i] < 10000 ? 1 : 0)}k` : Math.round(edges[i])}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="actions">
          <button className="btn ghost" onClick={onBack}>
            ← Back
          </button>
          {(step === 'intro' || step === 'error' || step === 'review') && (
            <button className="btn ghost" onClick={() => onDone(null)}>
              Continue without calibration
            </button>
          )}
          {(step === 'intro' || step === 'error' || step === 'review') && (
            <button className={`btn ${step === 'review' ? 'ghost' : 'primary'}`} onClick={startOthers}>
              {step === 'intro' ? '🎙️ Start' : '↻ Recalibrate'}
            </button>
          )}
          {step === 'review' && profile && (
            <button className="btn primary" onClick={() => onDone(profile)}>
              Continue →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
