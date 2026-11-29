import { useEffect, useRef, useState } from 'react';
import { audioEngine, micErrorMessage } from '../audio/engine';
import { bandEdges, bandFeatures, TONAL_CAPTURE_SHARE } from '../audio/dsp';
import { CALIBRATION_CONFIG } from '../audio/config';
import { summarizeCalibration, type CalibrationSample } from '../audio/calibration';
import type { CalibrationProfile } from '../types';
import { LevelMeter } from './common';

const TARGET_SHOTS = 3;
const WINDOW_MS = 15000;

interface Props {
  calibration: CalibrationProfile | null;
  onDone: (c: CalibrationProfile | null) => void;
  onBack: () => void;
}

type Status = 'idle' | 'starting' | 'listening' | 'done' | 'error';

export function GunSoundCalibration({ calibration, onDone, onBack }: Props) {
  const [status, setStatus] = useState<Status>(calibration ? 'done' : 'idle');
  const [profile, setProfile] = useState<CalibrationProfile | null>(calibration);
  const [count, setCount] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const begin = async () => {
    stopRef.current?.();
    setStatus('starting');
    setError('');
    try {
      await audioEngine.start();
    } catch (e) {
      setError(micErrorMessage(e));
      setStatus('error');
      return;
    }
    audioEngine.configure(CALIBRATION_CONFIG);
    const sr = audioEngine.sampleRate;
    const samples: CalibrationSample[] = [];
    let floor = 1e-4;
    setCount(0);
    setStatus('listening');

    const finish = () => {
      stopRef.current?.();
      const p = summarizeCalibration(samples, floor);
      if (p) {
        setProfile(p);
        setStatus('done');
      } else {
        setError('No sharp sound detected. Fire closer to the device and check the mic is not muted.');
        setStatus('error');
      }
    };
    const off = audioEngine.on((ev) => {
      if (ev.type === 'tick') {
        setLevel(ev.level);
        if (samples.length === 0) floor = ev.floor;
      } else if (ev.type === 'transient' && ev.tonalRatio <= TONAL_CAPTURE_SHARE) {
        samples.push({ peak: ev.peak, features: bandFeatures(ev.snippet, sr) });
        setCount(samples.length);
        if (samples.length >= TARGET_SHOTS) finish();
      }
    });
    const timer = setTimeout(finish, WINDOW_MS);
    stopRef.current = () => {
      off();
      clearTimeout(timer);
      stopRef.current = null;
    };
  };

  const snr = profile ? profile.meanPeakDbfs - profile.floorDbfs : 0;
  const edges = bandEdges(audioEngine.sampleRate);
  const tpl = profile?.template ?? [];
  const lo = Math.min(...tpl);
  const hi = Math.max(...tpl);

  return (
    <div className="screen">
      <div className="panel">
        <h2>Shot Sound Calibration</h2>
        <p className="muted">
          Put the device where it will sit during sessions (about 1–2 m from the muzzle), press start, then fire{' '}
          {TARGET_SHOTS} shots within {WINDOW_MS / 1000} s. This sets the trigger level and records what your shot
          sounds like.
        </p>

        {status === 'listening' && (
          <div className="calib-live" data-testid="calib-listening">
            <div className="big-count">
              {count}/{TARGET_SHOTS}
            </div>
            <p>Fire now…</p>
            <LevelMeter level={level} />
          </div>
        )}

        {status === 'error' && <p className="error">{error}</p>}

        {status === 'done' && profile && (
          <div className="calib-results" data-testid="calib-done">
            <div className="stat-grid">
              <div className="stat">
                <span>Shots captured</span>
                <b>{profile.shots}</b>
              </div>
              <div className="stat">
                <span>Avg shot peak</span>
                <b>{profile.meanPeakDbfs.toFixed(0)} dBFS</b>
              </div>
              <div className="stat">
                <span>Background</span>
                <b>{profile.floorDbfs.toFixed(0)} dBFS</b>
              </div>
              <div className="stat">
                <span>Shot vs background</span>
                <b>{snr.toFixed(0)} dB</b>
              </div>
              <div className="stat">
                <span>Shot-to-shot match</span>
                <b>{profile.consistency}%</b>
              </div>
            </div>
            <h4>Sound fingerprint (energy per frequency band)</h4>
            <div className="bands">
              {tpl.map((v, i) => (
                <div key={i} className="band">
                  <div className="band-bar" style={{ height: `${hi > lo ? 10 + ((v - lo) / (hi - lo)) * 90 : 50}%` }} />
                  <span>{edges[i] >= 1000 ? `${(edges[i] / 1000).toFixed(edges[i] < 10000 ? 1 : 0)}k` : Math.round(edges[i])}</span>
                </div>
              ))}
            </div>
            {profile.clipped && <p className="warn">The mic overloaded (clipped). It still works, but moving the device a bit further away gives a cleaner fingerprint.</p>}
            {profile.consistency < 60 && profile.shots > 1 && (
              <p className="warn">Your shots sounded quite different from each other. Leave “strict match” off or the app may ignore real shots.</p>
            )}
            {snr < 20 && <p className="warn">Shots are only {snr.toFixed(0)} dB above the background. Expect missed or false detections; move closer or find a quieter spot.</p>}
          </div>
        )}

        <div className="actions">
          <button className="btn ghost" onClick={onBack}>
            ← Back
          </button>
          <button className="btn ghost" onClick={() => onDone(null)}>
            Continue without calibration
          </button>
          {status !== 'listening' && (
            <button className="btn primary" onClick={begin} disabled={status === 'starting'}>
              {status === 'done' || status === 'error' ? '↻ Recalibrate' : '🎙️ Start calibration'}
            </button>
          )}
          {status === 'done' && profile && (
            <button className="btn primary" onClick={() => onDone(profile)}>
              Continue →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
