import { computeStats, fmtMs, type Stats } from '../services/stats';
import { POSTURES, type Shot } from '../types';

export function StatsGrid({ stats, extra }: { stats: Stats | null; extra?: Array<[string, string | number]> }) {
  const cells: Array<[string, string | number]> = [
    ['Shots', stats?.n ?? 0],
    ['Average', fmtMs(stats?.mean)],
    ['Median', fmtMs(stats?.median)],
    ['Best', fmtMs(stats?.best)],
    ['Worst', fmtMs(stats?.worst)],
    ['Spread (SD)', stats && stats.n > 1 ? `± ${Math.round(stats.sd)} ms` : '—'],
    ...(extra ?? [])
  ];
  return (
    <div className="stat-grid">
      {cells.map(([k, v]) => (
        <div key={k} className="stat">
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}

export function ShotTable({ shots, showPlayer }: { shots: Shot[]; showPlayer: boolean }) {
  if (shots.length === 0) return <p className="muted">No valid shots recorded.</p>;
  return (
    <div className="table-wrap">
      <table className="shots-table">
        <thead>
          <tr>
            <th>#</th>
            {showPlayer && <th>Player</th>}
            <th>Reaction</th>
            <th>Timing</th>
            <th>Match</th>
            <th>Posture</th>
            <th>Wait</th>
          </tr>
        </thead>
        <tbody>
          {shots.map((s, i) => (
            <tr key={s.id}>
              <td>{i + 1}</td>
              {showPlayer && <td>{s.playerName}</td>}
              <td>
                <b>{fmtMs(s.reactionTimeMs)}</b>
              </td>
              <td title={s.timing === 'acoustic' ? 'Beep and shot both timed by the mic' : 'Beep not heard by mic; latency estimated'}>
                {s.timing === 'acoustic' ? '🎧 mic' : '⚠ est.'}
              </td>
              <td>{s.confidence == null ? '—' : `${s.confidence}%`}</td>
              <td>{POSTURES[s.posture]?.label ?? s.posture}</td>
              <td>{(s.waitMs / 1000).toFixed(1)} s</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PlayerBreakdown({ shots }: { shots: Shot[] }) {
  const names = [...new Set(shots.map((s) => s.playerName))];
  if (names.length < 2) return null;
  return (
    <div className="table-wrap">
      <table className="shots-table">
        <thead>
          <tr>
            <th>Player</th>
            <th>Shots</th>
            <th>Average</th>
            <th>Best</th>
            <th>Spread</th>
          </tr>
        </thead>
        <tbody>
          {names.map((n) => {
            const st = computeStats(shots.filter((s) => s.playerName === n).map((s) => s.reactionTimeMs));
            return (
              <tr key={n}>
                <td>{n}</td>
                <td>{st?.n}</td>
                <td>{fmtMs(st?.mean)}</td>
                <td>{fmtMs(st?.best)}</td>
                <td>{st && st.n > 1 ? `± ${Math.round(st.sd)} ms` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
