import { testOverrides } from '../audio/config';

/** Speaks a short phrase. Resolves when finished (or after a safety timeout). */
export function speak(text: string): Promise<void> {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (!synth || testOverrides().silent) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = 1.1;
    u.onend = finish;
    u.onerror = finish;
    synth.speak(u);
    setTimeout(finish, 600 + text.length * 90);
  });
}

/** Call inside a tap: some browsers only allow speech after the user has interacted. */
export function primeSpeech(): void {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (synth && !testOverrides().silent) synth.speak(new SpeechSynthesisUtterance(''));
}

/** Keeps the screen on while the session runs (otherwise the phone sleeps and audio stops). */
export function keepScreenOn(): () => void {
  type Sentinel = { release: () => Promise<void> };
  const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Sentinel> } };
  if (!nav.wakeLock) return () => {};
  let sentinel: Sentinel | null = null;
  let active = true;
  const acquire = () => {
    if (active && document.visibilityState === 'visible')
      nav.wakeLock!.request('screen').then((s) => (active ? (sentinel = s) : void s.release()), () => undefined);
  };
  document.addEventListener('visibilitychange', acquire);
  acquire();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', acquire);
    void sentinel?.release().catch(() => undefined);
  };
}
