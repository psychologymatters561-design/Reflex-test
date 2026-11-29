import { useEffect, useRef, useState } from 'react';
import { uid, type Player } from '../types';
import { Avatar } from './common';

interface ProfileCreationProps {
  initialPlayers: Player[];
  maxPlayers: number;
  onComplete: (players: Player[]) => void;
  onSkip: () => void;
  onBack: () => void;
}

export function ProfileCreation({ initialPlayers, maxPlayers, onComplete, onSkip, onBack }: ProfileCreationProps) {
  const [players, setPlayers] = useState<Player[]>(initialPlayers);
  const [name, setName] = useState('');
  const [camError, setCamError] = useState<string | null>(null);
  const [camReady, setCamReady] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamError('Camera unavailable here. Players get an initial instead of a photo.');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { width: 320, height: 240, facingMode: 'user' }, audio: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (videoRef.current) videoRef.current.srcObject = s;
      })
      .catch(() => setCamError('Camera unavailable or blocked. Players get an initial instead of a photo.'));
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const trimmed = name.trim();
  const duplicate = players.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  const full = players.length >= maxPlayers;
  // Wait for real frames, otherwise an early tap would silently save a blank photo.
  const canAdd = trimmed.length > 0 && !duplicate && !full && (camReady || !!camError);

  const addPlayer = () => {
    if (!canAdd) return;
    let photoDataURL = '';
    const v = videoRef.current;
    if (v && v.videoWidth > 0) {
      const c = document.createElement('canvas');
      c.width = 240;
      c.height = 180;
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
      photoDataURL = c.toDataURL('image/jpeg', 0.8);
    }
    setPlayers([...players, { id: uid('player'), name: trimmed, photoDataURL }]);
    setName('');
  };

  return (
    <div className="screen">
      <div className="panel">
        <h2>Player Profiles</h2>
        <p className="muted">Up to {maxPlayers} shooters. Profiles are saved on this device.</p>

        <div className="profile-grid">
          <div className="camera-section">
            {camError ? <div className="camera-off">{camError}</div> : <video ref={videoRef} autoPlay playsInline muted className="camera-preview" onPlaying={() => setCamReady(true)} />}
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                addPlayer();
              }}
            >
              <input
                type="text"
                placeholder="Player name"
                maxLength={20}
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label="Player name"
              />
              <button type="submit" className="btn primary" disabled={!canAdd}>
                📸 {camError ? 'Add' : camReady ? 'Capture' : 'Camera…'}
              </button>
            </form>
            {duplicate && trimmed && <p className="warn">That name is already taken.</p>}
            {full && <p className="muted">Maximum of {maxPlayers} players reached.</p>}
          </div>

          <div className="players-list">
            {players.length === 0 && <p className="muted">No players yet.</p>}
            {players.map((p) => (
              <div key={p.id} className="player-card">
                <Avatar player={p} size={64} />
                <span>{p.name}</span>
                <button
                  className="icon-btn"
                  aria-label={`Remove ${p.name}`}
                  onClick={() => setPlayers(players.filter((x) => x.id !== p.id))}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="actions">
          <button className="btn ghost" onClick={onBack}>
            ← Back
          </button>
          <button className="btn ghost" onClick={onSkip}>
            Skip: Quick Test only
          </button>
          <button className="btn primary" disabled={players.length === 0} onClick={() => onComplete(players)}>
            Continue ({players.length}/{maxPlayers}) →
          </button>
        </div>
      </div>
    </div>
  );
}
