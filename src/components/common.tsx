import { toDb } from '../audio/dsp';
import type { Player } from '../types';

export function Avatar({ player, size = 56 }: { player: Pick<Player, 'name'> & { photoDataURL?: string }; size?: number }) {
  return player.photoDataURL ? (
    <img className="avatar" src={player.photoDataURL} alt={player.name} style={{ width: size, height: size }} />
  ) : (
    <span className="avatar avatar-initial" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {player.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Peak level meter, −60 dBFS … 0 dBFS. */
export function LevelMeter({ level }: { level: number }) {
  const db = toDb(level);
  const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  return (
    <div className="meter" title={`${db.toFixed(0)} dBFS`}>
      <div className={`meter-fill ${db > -3 ? 'hot' : ''}`} style={{ width: `${pct}%` }} />
      <span className="meter-label">{db <= -59 ? '−∞' : `${db.toFixed(0)} dBFS`}</span>
    </div>
  );
}
