import { useEffect, useState } from 'react';
import { MAX_DELAY_S, MIN_DELAY_S } from './audio/config';
import { storage } from './services/storage';
import { QUICK_PLAYER, uid, type CalibrationProfile, type GunProfile, type Player, type Session, type SessionSettings } from './types';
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
  const [{ guns, activeId }, setGunState] = useState(() => storage.loadGuns());
  /** Which gun the calibration screen edits: the active one, or a new one. */
  const [calibTarget, setCalibTarget] = useState<'active' | 'new'>('active');
  const [settings, setSettings] = useState<SessionSettings>(() => ({
    sensitivity: 'medium',
    matching: storage.loadGuns().guns.length ? 'normal' : 'off'
  }));
  const [session, setSession] = useState<Session | null>(null);
  const [live, setLive] = useState<{ playerId: string; handsFree: boolean; auto: boolean } | null>(null);
  const [history, setHistory] = useState<Session[]>([]);
  const [notice, setNotice] = useState('');

  const activeGun = guns.find((g) => g.id === activeId) ?? null;
  const calibration = activeGun?.profile ?? null;

  const saveGuns = (next: GunProfile[], nextActive: string | null) => {
    setGunState({ guns: next, activeId: nextActive });
    storage.saveGuns(next, nextActive);
  };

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

  const openCalibration = (target: 'active' | 'new') => {
    setCalibTarget(activeGun ? target : 'new');
    setScreen('calibration');
  };

  const saveProfiles = (ps: Player[]) => {
    setPlayers(ps);
    void storage.savePlayers(ps).catch(() => undefined);
    if (guns.length) setScreen('control');
    else openCalibration('new');
  };

  const calibrationDone = (profile: CalibrationProfile | null, name: string) => {
    if (profile) {
      if (calibTarget === 'active' && activeGun) {
        saveGuns(
          guns.map((g) => (g.id === activeGun.id ? { ...g, name, profile } : g)),
          activeGun.id
        );
      } else {
        const gun = { id: uid('gun'), name, profile };
        saveGuns([...guns, gun], gun.id);
      }
      setSettings((s) => ({ ...s, matching: s.matching === 'off' ? 'normal' : s.matching }));
    }
    setScreen('control');
  };

  /** A correction taught during a session ("that was my shot" / "that was cocking"). */
  const modelUpdated = (profile: CalibrationProfile) => {
    if (activeGun) saveGuns(guns.map((g) => (g.id === activeGun.id ? { ...g, profile } : g)), activeGun.id);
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

  const saveSession = async (s: Session): Promise<boolean> => {
    const done = { ...s, endedAt: Date.now() };
    if (done.shots.length + done.falseStarts.length + done.noShots === 0) return false;
    setSession(done);
    await storage.saveSession(done).catch(() => setNotice('Could not save this session to history.'));
    return true;
  };

  const endSession = async (s: Session) => setScreen((await saveSession(s)) ? 'results' : 'control');

  return (
    <div className="app">
      {notice && (
        <div className="notice" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}

      {screen === 'splash' && (
        <Splash
          onStart={() => setScreen(players.length || guns.length ? 'control' : 'profiles')}
          onGunSetup={() => openCalibration('active')}
          onHistory={openHistory}
          gunName={activeGun?.name ?? null}
        />
      )}

      {screen === 'profiles' && (
        <ProfileCreation
          initialPlayers={players}
          maxPlayers={3}
          onComplete={saveProfiles}
          onSkip={() => (guns.length ? setScreen('control') : openCalibration('new'))}
          onBack={() => setScreen('splash')}
        />
      )}

      {screen === 'calibration' && (
        <GunSoundCalibration
          key={`${calibTarget}-${activeId}`}
          gun={calibTarget === 'active' ? activeGun : null}
          settings={settings}
          onDone={calibrationDone}
          onBack={() => setScreen(guns.length ? 'control' : 'splash')}
        />
      )}

      {screen === 'control' && (
        <SessionControl
          players={players}
          guns={guns}
          activeGunId={activeId}
          onSelectGun={(id) => saveGuns(guns, id)}
          settings={settings}
          onSettings={setSettings}
          onStart={startSession}
          onCalibrate={openCalibration}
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
          onModelUpdate={modelUpdated}
          onEnd={endSession}
          onRecalibrate={async (s) => {
            await saveSession(s);
            openCalibration('active');
          }}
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
