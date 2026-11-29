import { useState } from 'react';
import { computeStats, fmtMs } from '../services/stats';
import type { Session } from '../types';
import { exportSession } from './Results';
import { PlayerBreakdown, ShotTable, StatsGrid } from './ShotTable';

interface SessionHistoryProps {
  sessions: Session[];
  onDelete: (id: string) => void;
  onBack: () => void;
}

const who = (s: Session) => (s.mode === 'quick' ? 'Quick Test' : s.players.map((p) => p.name).join(', '));

export function SessionHistory({ sessions, onDelete, onBack }: SessionHistoryProps) {
  const [selected, setSelected] = useState<Session | null>(null);

  return (
    <div className="screen">
      <div className="panel">
        <h2>Session History</h2>
        {sessions.length === 0 ? (
          <p className="muted">No sessions recorded yet.</p>
        ) : (
          <div className="sessions-grid" data-testid="history-list">
            {sessions.map((s) => {
              const st = computeStats(s.shots.map((x) => x.reactionTimeMs));
              return (
                <button key={s.id} className="session-card" onClick={() => setSelected(s)}>
                  <div className="card-header">
                    <span>{new Date(s.startedAt).toLocaleString()}</span>
                    <span className="muted">{s.shots.length} shots</span>
                  </div>
                  <div className="muted small">{who(s)}</div>
                  <div className="card-stats">
                    <span>Avg {fmtMs(st?.mean)}</span>
                    <span>Best {fmtMs(st?.best)}</span>
                    {s.falseStarts.length > 0 && <span className="warn">{s.falseStarts.length} FS</span>}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {selected && (
          <div className="modal" role="dialog" aria-modal="true" onClick={() => setSelected(null)}>
            <div className="modal-content" onClick={(e) => e.stopPropagation()}>
              <button className="icon-btn close" aria-label="Close" onClick={() => setSelected(null)}>
                ✕
              </button>
              <h3>{new Date(selected.startedAt).toLocaleString()}</h3>
              <p className="muted small">{who(selected)}</p>
              <StatsGrid
                stats={computeStats(selected.shots.map((x) => x.reactionTimeMs))}
                extra={[['False starts', selected.falseStarts.length], ['No shot', selected.noShots]]}
              />
              <PlayerBreakdown shots={selected.shots} />
              <ShotTable shots={selected.shots} showPlayer={selected.players.length > 1} />
              <div className="actions">
                <button className="btn ghost" onClick={() => exportSession(selected)}>
                  💾 Export JSON
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    if (confirm('Delete this session permanently?')) {
                      onDelete(selected.id);
                      setSelected(null);
                    }
                  }}
                >
                  🗑 Delete
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="actions">
          <button className="btn ghost" onClick={onBack}>
            ← Back
          </button>
        </div>
      </div>
    </div>
  );
}
