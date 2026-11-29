interface SplashProps {
  onStart: () => void;
  onHistory: () => void;
}

export function Splash({ onStart, onHistory }: SplashProps) {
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
        <button className="btn secondary" onClick={onHistory}>
          📊 View History
        </button>
        <p className="info">
          Say <b>“start session”</b> and the beep comes at a random moment 1–50 s later. Your time runs from the instant the
          microphone hears the beep to the instant it hears your shot.
        </p>
      </div>
    </div>
  );
}
