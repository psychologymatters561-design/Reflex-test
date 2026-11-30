# Reflex Test Shooter

A browser shot timer for reflex training. Say **“start session”**. After a **random 1–50 s** wait with no countdown, the app beeps. It then measures how long it takes you to fire. It's tuned for **airsoft and other sharp sounds** (claps, cap guns, dry-fire clicks). No backend and no API keys. Profiles, calibration and history are stored on the device (IndexedDB / localStorage).

**▶ Live app: https://psychologymatters561-design.github.io/Reflex-test/**

Open it on your phone, allow the microphone, and calibrate. Every push to `main` redeploys it automatically (`.github/workflows/deploy.yml`).

## Run it locally

Requires **Node.js 22.12 or newer**. Check with `node -v`; `nvm use` picks the version from `.nvmrc`.

```bash
npm install
npm run dev          # http://localhost:5173
npm run dev:phone    # HTTPS on your LAN, so a phone can use the mic
npm test             # unit tests (DSP, timing, parser, stats)
npm run e2e          # Playwright end-to-end in Chromium with a simulated mic
E2E_BASE=/Reflex-test/ npm run e2e   # same, served exactly as GitHub Pages serves it
npm run build        # type-check + production build into dist/
```

Browsers only grant microphone and camera access on `https://` or `localhost`. That's why `dev:phone` serves HTTPS with a self-signed certificate: accept the warning on the phone once.

## How the timing works

The naive approach is: note the time you *told* the speaker to beep, then poll the mic every 50 ms. That gives you an error of tens of milliseconds:

| error source | typical size |
| --- | --- |
| speaker output latency (Bluetooth: far worse) | 10–200 ms |
| mic input latency | 5–40 ms |
| polling interval | 0–50 ms |
| analyser smoothing / FFT window | 20–40 ms |

This app times **both** events from the **same microphone** on the **same sample clock**:

1. An `AudioWorklet` inspects **every sample** (48,000 per second), not snapshots.
2. The mic hears the beep. A 2 kHz detector timestamps its onset in sample frames.
3. The mic hears the shot. A transient detector timestamps its onset in sample frames.
4. **Reaction = shot frame − beep frame.**

Speaker latency, mic latency and browser buffering delay both events by the same amount, so they cancel exactly. Measured accuracy:

- **Unit tests:** 200 randomized reps (latency 5–300 ms, varying loudness, speaker distortion, room echo). Every shot was detected. Error was −0.3 to −1.1 ms (mean −0.54 ms).
- **End-to-end:** in real Chromium, the full app measured 249.5 ms for a true 250 ms and 411.5 ms for a true 412 ms.

If the mic can't hear the beep (headphones, volume too low), the app falls back to the browser's latency estimate. Those shots are marked **⚠ est.** and can be off by tens of ms.

**Physics you can't avoid:** sound travels about 2.9 ms per metre. The beep travels from the device to your ear, and the shot travels back from the gun to the device. Every metre of distance therefore adds about 5.8 ms to the measured time. Commercial shot timers have the same bias. Keep the device at the same distance every time so your results stay comparable.

## Detection pipeline (`src/audio/dsp.ts`)

- **250 Hz high-pass:** removes handling noise, wind and HVAC rumble.
- **Adaptive noise floor:** a running mean of |x|. It warms up for 250 ms. After that it is updated with a cap, so a shot and its echoes can't inflate it.
- **Trigger:** |x| > max(ratio × floor, absolute minimum), with the onset accurate to the sample. Sensitivity presets set the ratio. Calibration sets the absolute minimum: 35% of your quietest calibration shot, for medium sensitivity.
- **100 ms lock-out after a shot:** echoes off walls and baffles are not counted as new shots.
- **Beep detector:** a narrow band-pass at 2 kHz. It only fires on a *sustained* tone with more than 50% of its energy in that band, so a shot never counts as the beep.
- **While the beep sounds:** the shot detector listens through a notch filter (signal minus band-pass), so a shot fired *during* the beep is still caught. A capture counts as "the beep" only if at least 80% of its energy is at 2 kHz. A distorted phone speaker stays above that line; beep plus shot drops below it.
- **Fingerprint:** log energy in 12 half-octave bands from 250 Hz to 16 kHz, with the level removed (shape only). Each shot gets a "match %" against your calibrated sound. **Strict match** ignores sounds below 60%.

## Rules

- **False start:** any shot during the wait. A shot less than **100 ms** after the beep also counts as a false start. 100 ms is the athletics false-start rule: nobody reacts that fast, so it was anticipation.
- **No shot:** nothing detected within 6 s of the beep.
- The screen stays on **STAND BY** until you fire. There is no visual cue at the beep, because this tests reaction to sound.
- Starting positions (gun down, gun up, and so on) are **tags you choose**. The app does not detect your posture.

## Known limits (honest list)

- **Uniform 1–50 s delay:** the longer you wait, the more certain the beep becomes. At 45 s you know it must come within 5 s. Psychologists call this the *foreperiod effect*: reaction times get faster late in the window. If you want truly memoryless timing, an exponential delay distribution removes it.
- **Some phones ignore** `autoGainControl: false` / `noiseSuppression: false`. Calibration shows whether shots stand out clearly from the background.
- **iOS** may play audio more quietly while the mic is open. Turn the volume up and check that results show 🎧 mic, not ⚠ est.
- **Voice commands** use the browser's speech service. In Chrome that audio goes to Google's servers. Firefox has no support. Chrome, Edge and Safari work.
- **Other shooters next to you:** a nearby lane can trigger the detector. Calibrate at your usual distance, use low sensitivity, and turn on strict match.
- **Shots very close to the beep:** if the beep is much louder at the mic than the shot, a shot fired during the beep's first ~80 ms can be masked. Anything that fast is a false start anyway.
