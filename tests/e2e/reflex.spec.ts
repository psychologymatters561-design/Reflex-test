import { expect, test, type Page } from '@playwright/test';

/**
 * Replaces the microphone with a Web Audio stream the test controls.
 * With `loopback` on, every beep the app schedules is "heard" by the fake mic
 * (as if from the speaker, 30 ms late), followed by a shot `reactionMs` later.
 */
function installFakeMic() {
  const w = window as unknown as Record<string, unknown>;
  w.__reflexTestConfig = { minDelayS: 1.5, maxDelayS: 2.0, resetMs: 1200, silent: true };
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  let ctx: AudioContext | null = null;
  let dest: MediaStreamAudioDestinationNode | null = null;
  const ensure = () => {
    if (ctx) return;
    ctx = new AudioContext();
    dest = ctx.createMediaStreamDestination();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.002;
    const bg = ctx.createBufferSource();
    bg.buffer = buf;
    bg.loop = true;
    bg.connect(dest);
    bg.start();
  };
  const burst = (at: number, amp = 0.7) => {
    const c = ctx!;
    const n = Math.round(c.sampleRate * 0.1);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * amp * Math.exp(-i / (c.sampleRate * 0.008));
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(dest!);
    s.start(at);
  };
  const tone = (at: number) => {
    const c = ctx!;
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.value = 2000;
    g.gain.value = 0;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.4, at + 0.002);
    g.gain.setValueAtTime(0.4, at + 0.075);
    g.gain.linearRampToValueAtTime(0, at + 0.08);
    o.connect(g).connect(dest!);
    o.start(at);
    o.stop(at + 0.09);
  };
  /** Cocking: two bright clicks 90 ms apart. */
  const cock = (at: number, amp = 0.2) => {
    const c = ctx!;
    const n = Math.round(c.sampleRate * 0.15);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    for (const [off, a] of [[0, amp], [Math.round(c.sampleRate * 0.09), amp * 0.8]]) {
      let prev = 0;
      for (let i = 0; i < c.sampleRate * 0.02 && off + i < n; i++) {
        const x = Math.random() * 2 - 1;
        d[off + i] += a * Math.exp(-i / (c.sampleRate * 0.0015)) * (x - prev);
        prev = x;
      }
    }
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(dest!);
    s.start(at);
  };
  /** Magazine: dull low thud, then a latch click 40 ms later. */
  const thud = (at: number, amp = 0.3, click = true) => {
    const c = ctx!;
    const n = Math.round(c.sampleRate * 0.1);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    let y = 0;
    const k = 1 - Math.exp((-2 * Math.PI * 600) / c.sampleRate);
    for (let i = 0; i < c.sampleRate * 0.05; i++) {
      y += ((Math.random() * 2 - 1) * 8 - y) * k;
      d[i] = amp * Math.exp(-i / (c.sampleRate * 0.008)) * y;
    }
    if (click) {
      let prev = 0;
      const off = Math.round(c.sampleRate * 0.04);
      for (let i = 0; i < c.sampleRate * 0.01; i++) {
        const x = Math.random() * 2 - 1;
        d[off + i] += amp * 0.7 * Math.exp(-i / (c.sampleRate * 0.0008)) * (x - prev);
        prev = x;
      }
    }
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(dest!);
    s.start(at);
  };
  const fake = {
    loopback: true,
    reactionMs: 250,
    /** amplitude of the shot reaching the mic (0.15 ≈ fired from a few feet away) */
    shotAmp: 0.7,
    /** what the loopback "fires" after the beep: the calibrated gun, or an unfamiliar thud */
    loopbackSound: 'shot' as 'shot' | 'thud',
    shot: (amp?: number) => (ensure(), burst(ctx!.currentTime + 0.01, amp ?? fake.shotAmp)),
    cock: (amp = 0.2) => (ensure(), cock(ctx!.currentTime + 0.01, amp)),
    mag: () => (ensure(), thud(ctx!.currentTime + 0.01))
  };
  w.__fakeMic = fake;
  window.addEventListener('reflex:beep-scheduled', (e) => {
    if (!fake.loopback) return;
    ensure();
    const at = ctx!.currentTime + (e as CustomEvent<{ delaySec: number }>).detail.delaySec + 0.03;
    tone(at);
    if (fake.loopbackSound === 'shot') burst(at + fake.reactionMs / 1000, fake.shotAmp);
    else thud(at + fake.reactionMs / 1000, 0.3, false);
  });
  navigator.mediaDevices.getUserMedia = async (c?: MediaStreamConstraints) => {
    if (c?.audio && !c.video) {
      ensure();
      await ctx!.resume();
      return dest!.stream;
    }
    return original(c);
  };
}

const fake = (page: Page, js: string) => page.evaluate(`window.__fakeMic.${js}`);

test('full flow: setup check → learn cocking/magazine/shots from 5 ft → sounds named → teach a miss → history', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript(installFakeMic);
  await page.goto('./');

  // Splash → profiles (fake camera) → gun setup (no gun yet)
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByLabel('Player name').fill('Alex');
  await page.getByRole('button', { name: /📸 Capture/ }).click();
  await expect(page.locator('.player-card img')).toHaveAttribute('src', /^data:image\/jpeg/);
  await page.getByRole('button', { name: /Continue \(1\/3\)/ }).click();

  // Setup check: mic flags + the mic hears the test beep
  await expect(page.getByTestId('calib-check')).toBeVisible();
  await page.getByLabel('Gun name').fill('Glock GBB');
  await page.getByRole('button', { name: /Turn on microphone/ }).click();
  await expect(page.getByTestId('mic-check')).toContainText('Noise suppression off');
  await page.getByTestId('test-beep').click();
  await expect(page.getByTestId('mic-check')).toContainText('The mic heard the beep');
  await page.getByTestId('calib-start').click();

  // 1 background (skip) → 2 cocking → 3 magazine
  await expect(page.getByTestId('calib-other')).toBeVisible();
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByTestId('calib-cock')).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await fake(page, 'cock()');
    await page.waitForTimeout(450);
  }
  await page.getByRole('button', { name: 'Next →' }).click();
  await expect(page.getByTestId('calib-magazine')).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await fake(page, 'mag()');
    await page.waitForTimeout(450);
  }
  await page.getByRole('button', { name: 'Next →' }).click();

  // 4 shots from ~5 ft (quiet), with LOUDER cocking near the phone in between
  await expect(page.getByTestId('calib-shot')).toBeVisible();
  await fake(page, 'shotAmp = 0.15');
  for (let i = 0; i < 5; i++) {
    await fake(page, 'shot()');
    await page.waitForTimeout(450);
    if (i < 4) {
      await fake(page, 'cock(0.5)');
      await page.waitForTimeout(450);
    }
  }
  await expect(page.getByTestId('calib-done')).toBeVisible();
  await expect(page.locator('.stat', { hasText: 'Shots learned' })).toContainText('5');
  await expect(page.getByTestId('calib-quality')).toContainText(/Excellent|Good/);

  // Test panel names every sound
  const tests = page.getByTestId('calib-tests').locator('li').first();
  await fake(page, 'shot(0.1)');
  await expect(tests).toContainText('SHOT');
  await page.waitForTimeout(300);
  await fake(page, 'cock()');
  await expect(tests).toContainText('cocking');
  await page.waitForTimeout(300);
  await fake(page, 'mag()');
  await expect(tests).toContainText('magazine');
  await page.getByRole('button', { name: /Save gun/ }).click();

  // Start screen shows the gun and a recalibrate button
  await expect(page.getByTestId('gun-card')).toContainText('Glock GBB');
  await expect(page.getByTestId('recalibrate')).toBeVisible();

  // Rep 1: cocking during the wait is named and ignored; shot from ~5 ft timed
  await page.getByRole('button', { name: /START SESSION/ }).click();
  await expect(page.getByTestId('standby')).toBeVisible();
  await expect(page.getByTestId('live-recalibrate')).toBeVisible();
  await page.waitForTimeout(500);
  await fake(page, 'cock()');
  await expect(page.getByTestId('ignored')).toContainText('cocking');
  const result = page.getByTestId('rep-result-ms');
  await expect(result).toBeVisible({ timeout: 10_000 });
  const ms1 = Number(await result.getAttribute('data-ms'));
  console.log(`rep 1 measured ${ms1} ms (truth 250 ms)`);
  expect(Math.abs(ms1 - 250)).toBeLessThan(5);

  // Rep 2: the "gun" makes a sound it never learned → no shot → user teaches it
  await fake(page, "loopbackSound = 'thud'");
  await fake(page, 'reactionMs = 333');
  await page.getByRole('button', { name: /Next rep/ }).click();
  await expect(page.getByTestId('no-shot')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('teach-missed').getByRole('button').click();
  await expect(page.getByTestId('taught')).toContainText('Learned');
  const ms2 = Number(await result.getAttribute('data-ms'));
  console.log(`rep 2 (taught) recorded ${ms2} ms (truth 333 ms)`);
  expect(Math.abs(ms2 - 333)).toBeLessThan(5);

  // Rep 3: a real shot during the wait → false start → user says it was cocking → discarded
  await fake(page, 'loopback = false');
  await page.getByRole('button', { name: /Next rep/ }).click();
  await expect(page.getByTestId('standby')).toBeVisible();
  await page.waitForTimeout(400);
  await fake(page, 'shot()');
  await expect(page.getByTestId('false-start')).toBeVisible({ timeout: 5_000 });
  await page.getByTestId('teach-wrong').getByRole('button', { name: /cocking/ }).click();
  await expect(page.getByTestId('taught')).toContainText('discarded');

  // Results: 2 shots (one taught), no false starts (the discarded one is gone)
  await page.getByRole('button', { name: /End session/ }).click();
  await expect(page.getByText('Session Complete')).toBeVisible();
  await expect(page.locator('.stat', { hasText: /^Shots/ }).first()).toContainText('2');
  await expect(page.locator('.stat', { hasText: 'False starts' })).toContainText('0');

  // History and the gun survive a reload; recalibrate is one tap from home
  await page.reload();
  await expect(page.getByTestId('gun-setup')).toContainText('Glock GBB');
  await page.getByRole('button', { name: /View History/ }).click();
  await expect(page.getByTestId('history-list').locator('.session-card')).toHaveCount(1);

  expect(errors).toEqual([]);
});

test('auto mode: back-to-back reps with no taps until STOP', async ({ page }) => {
  await page.addInitScript(installFakeMic);
  await page.goto('./');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: /Skip: Quick Test only/ }).click();
  await page.getByRole('button', { name: /Skip setup/ }).click();
  await fake(page, 'reactionMs = 300');
  await page.getByTestId('start-auto').click();
  await expect(page.getByTestId('auto-badge')).toBeVisible();
  // three reps complete on their own: wait → beep → shot → reset → wait → …
  await expect(page.locator('.timeline li')).toHaveCount(3, { timeout: 25_000 });
  for (const t of await page.locator('.timeline li b').allInnerTexts()) expect(t).toMatch(/^(29[5-9]|30[0-5]) ms$/);
  await page.getByTestId('auto-stop').click();
  await expect(page.getByText('Session Complete')).toBeVisible();
  await expect(page.locator('.stat', { hasText: /^Shots/ }).first()).toContainText(/[34]/);
});

test('quick test without profiles or calibration', async ({ page }) => {
  await page.addInitScript(installFakeMic);
  await page.goto('./');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: /Skip: Quick Test only/ }).click();
  await page.getByRole('button', { name: /Skip setup/ }).click();
  await expect(page.getByRole('button', { name: /With Profiles/ })).toBeDisabled();
  await page.getByRole('button', { name: /START SESSION/ }).click();
  const result = page.getByTestId('rep-result-ms');
  await expect(result).toBeVisible({ timeout: 10_000 });
  expect(Math.abs(Number(await result.getAttribute('data-ms')) - 250)).toBeLessThan(5);
  await expect(page.locator('.live-header h2')).toHaveText('Quick Test');
});
