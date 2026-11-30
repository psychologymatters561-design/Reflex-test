interface SplashProps {
  onStart: () => void;
  onGunSetup: () => void;
  onHistory: () => void;
  gunName: string | null;
}

export function Splash({ onStart, onGunSetup, onHistory, gunName }: SplashProps) {
  return (
    <div className="screen center">
      <div className="splash">
        <h1 className="title">REFLEX TEST SHOOTER</h1>
        <p className="subtitle">Random beep. One shot. Millisecond truth.</p>
        <button className="target-button" onClick={onStart} aria-label="Start">
          <span className="ring r1" />
          <span className="ring r2" />
          <span className="ring r3" />
          <span className="target-label">START</span>
        </button>
        <div className="row wrap center-row">
          <button className="btn primary" onClick={onGunSetup} data-testid="gun-setup">
            🎯 {gunName ? `Gun sound setup (${gunName})` : 'Set up your gun sound'}
          </button>
          <button className="btn secondary" onClick={onHistory}>
            📊 View History
          </button>
        </div>
        <p className="info">
          Say <b>“start session”</b> and the beep comes at a random moment 1–50 s later. Your time runs from the instant the
          microphone hears the beep to the instant it hears your shot.
        </p>
      </div>
    </div>
  );
}
