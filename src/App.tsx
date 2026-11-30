import { useEffect, useState } from 'react';
import { MAX_DELAY_S, MIN_DELAY_S } from './audio/config';
import { storage } from './services/storage';
import { QUICK_PLAYER, uid, type CalibrationProfile, type Player, type Session, type SessionSettings } from './types';
import { Splash } from './components/Splash';
import { ProfileCreation } from './components/ProfileCreation';
import { GunSoundCalibration } from './components/GunSoundCalibration';
import { SessionControl } from './components/SessionControl';
import { LiveSession } from './components/LiveSession';
import { Results } from './components/Results';
import { SessionHistory } from './components/SessionHistory';

type Screen = 'splash' | 'profiles' | 'calibration' | 'control' | 'live' | 'results' | 'history';

export default function App() {
  const [screen, setScreen] = useState<Screen>('splash');
  const [players, setPlayers] = useState<Player[]>([]);
  const [calibration, setCalibration] = useState<CalibrationProfile | null>(() => storage.loadCalibration());
  const [settings, setSettings] = useState<SessionSettings>(() => ({ sensitivity: 'medium', matching: storage.loadCalibration() ? 'normal' : 'off' }));
  const [session, setSession] = useState<Session | null>(null);
  const [live, setLive] = useState<{ playerId: string; handsFree: boolean; auto: boolean } | null>(null);
  const [history, setHistory] = useState<Session[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    storage
      .getPlayers()
      .then(setPlayers)
      .catch(() => setNotice("This browser blocks local storage, so profiles and history won't be saved."));
  }, []);

  const openHistory = async () => {
    setHistory(await storage.getAllSessions().catch(() => []));
    setScreen('history');
  };

  const saveProfiles = (ps: Player[]) => {
    setPlayers(ps);
    void storage.savePlayers(ps).catch(() => undefined);
    setScreen('calibration');
  };

  const startSession = (mode: 'profiled' | 'quick', player: Player | null, viaVoice: boolean, auto: boolean) => {
    setSession({
      id: uid('session'),
      mode,
      players: mode === 'profiled' ? players : [],
      startedAt: Date.now(),
      endedAt: null,
      shots: [],
      falseStarts: [],
      noShots: 0,
      auto,
      settings: { ...settings, calibrated: !!calibration, minDelayS: MIN_DELAY_S, maxDelayS: MAX_DELAY_S }
    });
    setLive({ playerId: player?.id ?? QUICK_PLAYER.id, handsFree: viaVoice, auto });
    setScreen('live');
  };

  const endSession = async (s: Session) => {
    const done = { ...s, endedAt: Date.now() };
    if (done.shots.length + done.falseStarts.length + done.noShots === 0) return setScreen('control');
    setSession(done);
    setScreen('results');
    await storage.saveSession(done).catch(() => setNotice('Could not save this session to history.'));
  };

  return (
    <div className="app">
      {notice && (
        <div className="notice" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}

      {screen === 'splash' && <Splash onStart={() => setScreen(players.length || calibration ? 'control' : 'profiles')} onHistory={openHistory} />}

      {screen === 'profiles' && (
        <ProfileCreation
          initialPlayers={players}
          maxPlayers={3}
          onComplete={saveProfiles}
          onSkip={() => setScreen('calibration')}
          onBack={() => setScreen('splash')}
        />
      )}

      {screen === 'calibration' && (
        <GunSoundCalibration
          calibration={calibration}
          settings={settings}
          onDone={(c) => {
            setCalibration(c);
            storage.saveCalibration(c);
            setSettings((s) => ({ ...s, matching: c ? 'normal' : 'off' }));
            setScreen('control');
          }}
          onBack={() => setScreen('profiles')}
        />
      )}

      {screen === 'control' && (
        <SessionControl
          players={players}
          calibration={calibration}
          settings={settings}
          onSettings={setSettings}
          onStart={startSession}
          onCalibrate={() => setScreen('calibration')}
          onEditPlayers={() => setScreen('profiles')}
          onBack={() => setScreen('splash')}
        />
      )}

      {screen === 'live' && session && live && (
        <LiveSession
          session={session}
          players={players}
          initialPlayerId={live.playerId}
          initialHandsFree={live.handsFree}
          initialAuto={live.auto}
          calibration={calibration}
          settings={settings}
          onEnd={endSession}
        />
      )}

      {screen === 'results' && session && (
        <Results session={session} onNewSession={() => setScreen('control')} onHome={() => setScreen('splash')} />
      )}

      {screen === 'history' && (
        <SessionHistory
          sessions={history}
          onDelete={(id) => {
            setHistory((h) => h.filter((s) => s.id !== id));
            void storage.deleteSession(id);
          }}
          onBack={() => setScreen('splash')}
        />
      )}
    </div>
  );
}
