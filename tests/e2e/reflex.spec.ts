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
  const burst = (at: number) => {
    const c = ctx!;
    const n = Math.round(c.sampleRate * 0.1);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * 0.7 * Math.exp(-i / (c.sampleRate * 0.008));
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
  const cock = (at: number) => {
    const c = ctx!;
    const n = Math.round(c.sampleRate * 0.15);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    for (const [off, a] of [[0, 0.2], [Math.round(c.sampleRate * 0.09), 0.16]]) {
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
  const fake = {
    loopback: true,
    reactionMs: 250,
    shot: () => (ensure(), burst(ctx!.currentTime + 0.01)),
    cock: () => (ensure(), cock(ctx!.currentTime + 0.01))
  };
  w.__fakeMic = fake;
  window.addEventListener('reflex:beep-scheduled', (e) => {
    if (!fake.loopback) return;
    ensure();
    const at = ctx!.currentTime + (e as CustomEvent<{ delaySec: number }>).detail.delaySec + 0.03;
    tone(at);
    burst(at + fake.reactionMs / 1000);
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

test('full flow: profile → calibration → cocking ignored → timed reps → false start → results → history', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript(installFakeMic);
  await page.goto('./');

  // Splash → profiles (fake camera)
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByLabel('Player name').fill('Alex');
  await page.getByRole('button', { name: /📸 Capture/ }).click();
  await expect(page.locator('.player-card')).toHaveText(/Alex/);
  await expect(page.locator('.player-card img')).toHaveAttribute('src', /^data:image\/jpeg/);
  await page.getByRole('button', { name: /Continue \(1\/3\)/ }).click();

  // Calibration step 1: sounds that are NOT shots (cocking)
  await page.getByRole('button', { name: /🎙️ Start/ }).click();
  await expect(page.getByTestId('calib-others')).toBeVisible();
  await page.waitForTimeout(400);
  for (let i = 0; i < 3; i++) {
    await fake(page, 'cock()');
    await page.waitForTimeout(400);
  }
  await page.getByRole('button', { name: /go to step 2/ }).click();

  // Step 2: five shots, cocking between them (must not be learned as shots)
  await expect(page.getByTestId('calib-listening')).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await fake(page, 'shot()');
    await page.waitForTimeout(450);
    if (i < 4) {
      await fake(page, 'cock()');
      await page.waitForTimeout(450);
    }
  }
  await expect(page.getByTestId('calib-done')).toBeVisible();
  await expect(page.locator('.stat', { hasText: 'Shots learned' })).toContainText('5');
  await expect(page.getByTestId('calib-quality')).toContainText(/Excellent|Good/);

  // Test panel: a shot is recognised, cocking is ignored
  await fake(page, 'shot()');
  await expect(page.getByTestId('calib-tests').locator('li').first()).toContainText('SHOT');
  await page.waitForTimeout(400);
  await fake(page, 'cock()');
  await expect(page.getByTestId('calib-tests').locator('li').first()).toContainText('ignored');
  await page.getByRole('button', { name: 'Continue →' }).click();

  // Rep 1: cock during the wait (ignored, no false start), then beep → shot 250 ms later
  await page.getByRole('button', { name: /START SESSION/ }).click();
  await expect(page.getByTestId('standby')).toBeVisible();
  await page.waitForTimeout(500);
  await fake(page, 'cock()');
  await expect(page.getByTestId('ignored')).toBeVisible();
  const result = page.getByTestId('rep-result-ms');
  await expect(result).toBeVisible({ timeout: 10_000 });
  const ms1 = Number(await result.getAttribute('data-ms'));
  console.log(`rep 1 measured ${ms1} ms (truth 250 ms)`);
  expect(Math.abs(ms1 - 250)).toBeLessThan(5);
  await expect(page.getByTestId('rep-timing')).toHaveAttribute('data-timing', 'acoustic');

  // Rep 2: a real shot during the wait → false start
  await fake(page, 'loopback = false');
  await page.getByRole('button', { name: /Next rep/ }).click();
  await expect(page.getByTestId('standby')).toBeVisible();
  await page.waitForTimeout(400);
  await fake(page, 'shot()');
  await expect(page.getByTestId('false-start')).toBeVisible({ timeout: 5_000 });

  // Rep 3: slower reaction
  await fake(page, 'loopback = true');
  await fake(page, 'reactionMs = 412');
  await page.getByRole('button', { name: /Next rep/ }).click();
  await expect(result).toBeVisible({ timeout: 10_000 });
  const ms3 = Number(await result.getAttribute('data-ms'));
  console.log(`rep 3 measured ${ms3} ms (truth 412 ms)`);
  expect(Math.abs(ms3 - 412)).toBeLessThan(5);

  // Results
  await page.getByRole('button', { name: /End session/ }).click();
  await expect(page.getByText('Session Complete')).toBeVisible();
  await expect(page.locator('.stat', { hasText: /^Shots/ }).first()).toContainText('2');
  await expect(page.locator('.stat', { hasText: 'False starts' })).toContainText('1');

  // History survives a reload (IndexedDB)
  await page.reload();
  await page.getByRole('button', { name: /View History/ }).click();
  await expect(page.getByTestId('history-list').locator('.session-card')).toHaveCount(1);
  await expect(page.locator('.session-card')).toContainText('Alex');

  expect(errors).toEqual([]);
});

test('auto mode: back-to-back reps with no taps until STOP', async ({ page }) => {
  await page.addInitScript(installFakeMic);
  await page.goto('./');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: /Skip: Quick Test only/ }).click();
  await page.getByRole('button', { name: /Continue without calibration/ }).click();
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
  await page.getByRole('button', { name: /Continue without calibration/ }).click();
  await expect(page.getByRole('button', { name: /With Profiles/ })).toBeDisabled();
  await page.getByRole('button', { name: /START SESSION/ }).click();
  const result = page.getByTestId('rep-result-ms');
  await expect(result).toBeVisible({ timeout: 10_000 });
  expect(Math.abs(Number(await result.getAttribute('data-ms')) - 250)).toBeLessThan(5);
  await expect(page.locator('.live-header h2')).toHaveText('Quick Test');
});
