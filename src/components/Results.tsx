import { computeStats } from '../services/stats';
import type { Session } from '../types';
import { PlayerBreakdown, ShotTable, StatsGrid } from './ShotTable';

interface ResultsProps {
  session: Session;
  onNewSession: () => void;
  onHome: () => void;
}

export function exportSession(session: Session): void {
  const data = { ...session, statistics: computeStats(session.shots.map((s) => s.reactionTimeMs)), exportedAt: new Date().toISOString() };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `reflex_${new Date(session.startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Results({ session, onNewSession, onHome }: ResultsProps) {
  const stats = computeStats(session.shots.map((s) => s.reactionTimeMs));
  const estimated = session.shots.filter((s) => s.timing === 'estimated').length;
  return (
    <div className="screen">
      <div className="panel">
        <h2>Session Complete 🎯</h2>
        <StatsGrid stats={stats} extra={[['False starts', session.falseStarts.length], ['No shot', session.noShots]]} />
        {estimated > 0 && (
          <p className="warn">
            {estimated} shot(s) used estimated latency because the mic didn't hear the beep. Those times can be off by
            tens of ms. Use the device speaker, not headphones.
          </p>
        )}
        <PlayerBreakdown shots={session.shots} />
        <h3>All shots</h3>
        <ShotTable shots={session.shots} showPlayer={session.mode === 'profiled' && session.players.length > 1} />
        <div className="actions">
          <button className="btn ghost" onClick={() => exportSession(session)}>
            💾 Export JSON
          </button>
          <button className="btn primary" onClick={onNewSession}>
            🔄 New session
          </button>
          <button className="btn ghost" onClick={onHome}>
            🏠 Home
          </button>
        </div>
      </div>
    </div>
  );
}
