# Reflex Test Shooter

A browser shot timer for reflex training. Say **“start session”**. After a **random 1–50 s** wait with no countdown, the app beeps. It then measures how long it takes you to fire. Say **“auto mode”** and it runs rep after rep, hands-free, until you say **“stop”**. It's tuned for **airsoft and other sharp sounds** (claps, cap guns, dry-fire clicks). No backend and no API keys. Profiles, calibration and history are stored on the device (IndexedDB / localStorage).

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

- **Unit tests:** 500 randomized reps (latency 5–300 ms, varying loudness, speaker distortion, room echo). Every shot was detected. Error was −0.3 to −1.3 ms (mean −0.56 ms).
- **End-to-end:** in real Chromium, the full app measured 249.5 ms for a true 250 ms and 411.5 ms for a true 412 ms.

If the mic can't hear the beep (headphones, volume too low), the app falls back to the browser's latency estimate. Those shots are marked **⚠ est.** and can be off by tens of ms.

**Physics you can't avoid:** sound travels about 2.9 ms per metre. The beep travels from the device to your ear, and the shot travels back from the gun to the device. Every metre of distance therefore adds about 5.8 ms to the measured time. Commercial shot timers have the same bias. Keep the device at the same distance every time so your results stay comparable.

## Recognising *your* gun (not cocking, handling or music)

Calibration has two steps, recorded where the device will sit during sessions:

1. **What is NOT a shot** (12 s): cock or rack the gun, handle it, talk, play your usual music. Don't fire.
2. **Your shots**: fire 5 shots. Cocking between shots is fine. The app keeps the loudest sound, plus every sound that resembles it, and drops anything that sounds like step 1.

Every sound becomes three features: its **spectral shape** (1/3-octave bands, averaged over 4 windows), its **80 ms loudness envelope** (one sharp burst vs the click-clack of cocking vs sustained music), and its **level**. A sound counts as a shot only if:

- it scores at least the threshold against your recorded shots, **and**
- it scores higher against your shots than against your recorded non-shots.

The threshold is set automatically, halfway between "how alike your shots are" and "how close your non-shots come". The app reports the separation as Excellent, Good or Weak. The **Test it** panel then shows a live verdict for every sound you make. **Match my gun: strict** raises the bar.

The same check applies during the random wait. Cocking or music before the beep is ignored; only a real shot is a false start.

## Auto mode

- Tap **🔁 AUTO MODE** or say **“auto mode”**. Reps then run back-to-back with no taps: random 1–50 s wait → beep → shot → the phone **speaks the time** → 5 s reset (detector off: holster, cock) → next rep.
- To stop, say **“stop”** during the 5 s reset, or tap the big **STOP** button. It also pauses on its own after 3 reps in a row with no shot.
- The screen is kept awake (Wake Lock) for the whole session.
- Speech recognition is only on during the reset window. On Android it plays a chime every time it starts listening, and a chime during the wait would be a fake beep.

## Voice commands

| say | does |
| --- | --- |
| “start session” / “start session for Alex” | single reps (hands-free between reps if started by voice) |
| “auto mode” | hands-free back-to-back reps |
| “stop” / “end session” | ends the session |

## Detection pipeline (`src/audio/dsp.ts`)

- **250 Hz high-pass:** removes handling noise, wind and HVAC rumble.
- **Adaptive noise floor:** a running mean of |x|. It warms up for 250 ms. After that it is updated with a cap, so a shot and its echoes can't inflate it.
- **Onset:** the level must exceed max(ratio × floor, absolute minimum) **and** jump at least 4× above the last ~15 ms. A decaying tail therefore never re-triggers, but a shot right after a cocking click does. The onset is accurate to the sample.
- **Capture:** each onset hands over 85 ms of audio (from a ring buffer) for recognition.
- **50 ms lock-out after a sound**, so echoes aren't counted. If the sound turns out to be beep-shaped within 5 ms (the beep starting or ending), the lock-out is cancelled at once.
- **Beep detector:** a narrow band-pass at 2 kHz. It only fires on a *sustained* tone with more than 50% of its energy in that band. While the beep sounds, the shot detector listens through a notch filter, so a shot fired during the beep is still caught.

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
- **Other shooters next to you:** another gun of the same model sounds like yours. Calibrate at your usual distance; level is part of the match, so a gun further away scores lower. Use strict matching if needed.
- **Real-world recognition** has been verified on simulated gun, cocking and drum sounds, not on recordings of your actual gun. That's what the **Test it** panel is for: check that your gun shows ✅ and everything else ❌ before you rely on it.
- **Shots very close to the beep:** if the beep is much louder at the mic than the shot, a shot fired during the beep's first ~80 ms can be masked. Anything that fast is a false start anyway.
