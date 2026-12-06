import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { chromium, webkit, expect } from '@playwright/test';

const classic = 'http://127.0.0.1:4173/classic/index.html';
const reference = pathToFileURL('/tmp/starhop-reference/星跃远征.html').href;
const touch = action => `[data-touch="${action}"]`;
const hint = '#first-run-hint';
const results = [];

async function screenshot(page, name) {
  await page.screenshot({ path: `evidence/${name}.png`, timeout: 8000 });
}

async function scenario(browser, name, options, play) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.scoreProbe = { tracks: [], effects: 0 };
    const proto = window.AudioBufferSourceNode?.prototype;
    if (!proto) return;
    const start = proto.start;
    proto.start = function (...args) {
      const result = start.apply(this, args);
      if (this.loop && this.buffer?.duration >= 30) {
        window.scoreProbe.tracks.push({ duration: this.buffer.duration, running: this.context.state === 'running' });
      }
      return result;
    };
    const oscillator = window.OscillatorNode?.prototype;
    if (oscillator) {
      const startTone = oscillator.start;
      oscillator.start = function (...args) {
        const result = startTone.apply(this, args);
        window.scoreProbe.effects++;
        return result;
      };
    }
  });
  try {
    await play(page, context);
    assert.deepEqual(errors, [], 'JavaScript errors while playing');
    results.push({ name, passed: true });
    console.log('PASS', name);
  } catch (error) {
    await screenshot(page, `${name}-failure`).catch(() => {});
    results.push({ name, passed: false, error: error.stack });
    console.error('FAIL', name, error.stack, errors);
  } finally {
    await context.close();
  }
}

async function start(page, { url = classic, tap = false, captureGuide, title = /v5\.2\.21/ } = {}) {
  const press = locator => tap ? locator.tap() : locator.click();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveTitle(title);
  const launch = page.locator('#menu-screen [data-action="start"]');
  await expect(launch).toBeVisible({ timeout: 20000 });
  await press(launch);
  const guide = page.locator('#dialog[open]');
  await expect(guide.locator('.guide-panel').filter({ visible: true })).toHaveCount(1);
  await expect(guide.locator('.guide-quick-start, .guide-reference')).toHaveCount(0);
  const confirm = guide.locator('[data-action="confirm-start"]');
  await expect(confirm).toBeInViewport();
  if (captureGuide) await screenshot(page, captureGuide);
  await press(confirm);
  await press(page.locator('[data-story-close]'));
  await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'playing');
}

async function expectMusic(page) {
  await expect.poll(() => page.evaluate(() => window.scoreProbe.tracks.some(track => track.running)), { timeout: 12000 }).toBe(true);
}

async function inspectTouch(page, rotated) {
  await expect(page.locator('body')).toHaveClass(rotated ? /mobile-playing.*virtual-landscape/ : /mobile-playing/);
  if (!rotated) await expect(page.locator('body')).not.toHaveClass(/virtual-landscape/);
  for (const action of ['move', 'attack', 'jump', 'guard', 'dash', 'overdrive']) {
    await expect(page.locator(touch(action))).toBeVisible();
    if (action !== 'move') await expect(page.locator(`${touch(action)} svg`)).toBeVisible();
  }
  await expect(page.locator(hint)).toBeHidden();
  await expect(page.locator('#touch-controls [data-touch-label], .touch-stick-directions')).toHaveCount(0);
  await expect(page.locator('.touch-stick-label')).toHaveText('移 动');
  const layout = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#touch-controls [data-touch]')];
    return buttons.map(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      const center = document.elementFromPoint(x + width / 2, y + height / 2);
      return { name: button.dataset.touch, x, y, width, height,
        hit: center?.closest('[data-touch]') === button,
        inside: x >= -1 && y >= -1 && x + width <= innerWidth + 1 && y + height <= innerHeight + 1,
      };
    });
  });
  for (const [index, rect] of layout.entries()) {
    assert(rect.hit && rect.inside && Math.min(rect.width, rect.height) >= 42, JSON.stringify(rect));
    for (const other of layout.slice(0, index)) {
      assert(rect.x + rect.width <= other.x + 1 || other.x + other.width <= rect.x + 1 ||
        rect.y + rect.height <= other.y + 1 || other.y + other.height <= rect.y + 1,
        `${rect.name} overlaps ${other.name}: ${JSON.stringify(layout)}`);
    }
  }
}

async function controlGeometry(page) {
  await expect(page.locator(touch('jump'))).toBeVisible();
  return page.evaluate(() => {
    const selector = '#touch-controls [data-touch], .hud-weapon, .hud-pause, .control-settings-button';
    return [...document.querySelectorAll(selector)].map(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { action: element.dataset.touch ?? element.getAttribute('aria-label'), x, y, width, height };
    }).filter(rect => rect.width > 0 && rect.height > 0);
  });
}

async function classicGeometry(browser, options) {
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    await page.route(/^https?:/, route => route.abort());
    await start(page, { url: reference, tap: true, title: /v5\.2\.17/ });
    return await controlGeometry(page);
  } finally {
    await context.close();
  }
}

async function expectClassicGeometry(page, expected) {
  const actual = await controlGeometry(page);
  assert.equal(actual.length, expected.length);
  for (const [index, rect] of actual.entries()) {
    const old = expected[index];
    assert.equal(rect.action, old.action);
    for (const key of ['x', 'y', 'width', 'height']) {
      assert(Math.abs(rect[key] - old[key]) <= 1,
        `${rect.action} ${key}: expected ${old[key]}, received ${rect[key]}`);
    }
  }
}

async function expectScoreAudio(page) {
  const cues = {
    'mist-pass': 53.333, 'water-court': 51.429, 'cinnabar-road': 48, 'warden-road': 49.655,
    'court-drill': 33.103,
    'ember-vigil': 36.923, 'broken-seal': 39.070, 'ember-tempest': 41.739,
    'warden-oath': 36, 'warden-fracture': 43.636, 'warden-crown': 37.5,
    'seal-break': 3.2, 'ascension': 2.8, 'warden-entrance': 3.2,
    'warden-temper': 3.2, 'warden-eclipse': 2.8,
  };
  const lengths = await page.evaluate(async names => {
    const entry = document.querySelector('script[type="module"][src]').src;
    const script = await (await fetch(entry)).text();
    const context = new OfflineAudioContext(2, 32000, 32000);
    const result = {};
    for (const name of names) {
      const file = script.match(new RegExp(`${name}-[\\w-]+\\.js`))?.[0];
      if (!file) throw new Error(`Missing music module for ${name}`);
      const { default: recording } = await import(new URL(file, entry).href);
      const bytes = await (await fetch(recording)).arrayBuffer();
      const decoded = await context.decodeAudioData(bytes);
      result[name] = decoded.duration;
    }
    return result;
  }, Object.keys(cues));
  for (const [name, duration] of Object.entries(cues)) {
    assert(Math.abs(lengths[name] - duration) < .10, `${name}: ${lengths[name]} seconds`);
  }
}

async function gameplayTouch(page, context, rotated) {
  const point = async (selector, id, delta = 0) => {
    const rect = await page.locator(selector).boundingBox();
    assert(rect);
    return {
      id, x: rect.x + rect.width * (.5 + (rotated ? 0 : delta)),
      y: rect.y + rect.height * (.5 + (rotated ? delta : 0)),
    };
  };
  const client = await context.newCDPSession(page);
  const send = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  const move = await point(touch('move'), 1, .28);
  const jump = await point(touch('jump'), 2);
  const attack = await point(touch('attack'), 3);
  await send('touchStart', move);
  await expect(page.locator(touch('move'))).toHaveClass(/pressed/);
  const effects = await page.evaluate(() => window.scoreProbe.effects);
  await send('touchStart', move, jump);
  await expect(page.locator(touch('jump'))).toHaveClass(/pressed/);
  await expect.poll(() => page.evaluate(() => window.scoreProbe.effects)).toBeGreaterThan(effects);
  await send('touchStart', move, jump, attack);
  await expect(page.locator(touch('attack'))).toHaveClass(/pressed/);
  await send('touchCancel');
  await expect(page.locator('#touch-controls .pressed')).toHaveCount(0);
  await page.locator('.hud-pause').tap();
  await expect(page.locator('#touch-controls')).toBeHidden();
  await page.locator('#phase-screen [data-action="pause"]').tap();
  await expect(page.locator(touch('jump'))).toBeVisible();
  await expect(page.locator('#touch-controls .pressed')).toHaveCount(0);
}

const desktop = await chromium.launch();
const safari = await webkit.launch();
const phone = (width, height) => ({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
await Promise.all([
  scenario(desktop, 'desktop', { viewport: { width: 1280, height: 800 } }, async page => {
    await start(page, { captureGuide: 'desktop-guide' });
    await expect(page.locator(hint)).toBeVisible();
    await expect(page.locator(hint).locator('kbd')).toHaveCount(5);
    await expectMusic(page);
    await page.keyboard.down('KeyD');
    await page.keyboard.press('Space');
    await page.keyboard.press('KeyJ');
    await page.keyboard.up('KeyD');
    await expectScoreAudio(page);
    await expect(page.locator('#touch-controls')).toBeHidden();
    await screenshot(page, 'desktop');
    await page.keyboard.press('Escape');
    await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'paused');
    const tracks = await page.evaluate(() => window.scoreProbe.tracks.length);
    await page.keyboard.press('Escape');
    await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'playing');
    await expect.poll(() => page.evaluate(() => window.scoreProbe.tracks.length)).toBeGreaterThan(tracks);
  }),
  scenario(desktop, 'phone-landscape', phone(844, 390), async (page, context) => {
    const previous = await classicGeometry(desktop, phone(844, 390));
    await start(page, { tap: true, captureGuide: 'phone-guide' });
    await inspectTouch(page, false);
    await expectClassicGeometry(page, previous);
    await screenshot(page, 'phone-landscape');
    await expectMusic(page);
    await gameplayTouch(page, context, false);
  }),
  scenario(desktop, 'phone-rotated', phone(390, 844), async (page, context) => {
    const previous = await classicGeometry(desktop, phone(390, 844));
    await start(page, { tap: true });
    await inspectTouch(page, true);
    await expectClassicGeometry(page, previous);
    await screenshot(page, 'phone-rotated');
    await expectMusic(page);
    await gameplayTouch(page, context, true);
  }),
  scenario(desktop, 'compact-default-layout', phone(568, 320), async page => {
    const previous = await classicGeometry(desktop, phone(568, 320));
    await start(page, { tap: true });
    await inspectTouch(page, false);
    await expectClassicGeometry(page, previous);
    await screenshot(page, 'compact-default-layout');
  }),
  scenario(desktop, 'compact-saved-layout', phone(568, 320), async page => {
    await page.addInitScript(() => {
      const overlap = Object.fromEntries(['move', 'attack', 'jump', 'dash', 'guard', 'overdrive'].map(action => [action, { x: 50, y: 50 }]));
      localStorage.setItem('starhop.touch.v1', JSON.stringify({ v: 1, scale: 1.4, opacity: .8, positions: { landscape: overlap, portrait: {} } }));
    });
    await start(page, { tap: true });
    await inspectTouch(page, false);
    const panels = await page.locator('.hero-hud, .resonance-hud').evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().toJSON()));
    assert(panels[0].right + 4 <= panels[1].left, JSON.stringify(panels));
    await screenshot(page, 'compact-saved-layout');
  }),
  scenario(safari, 'webkit-phone', phone(390, 844), async page => {
    const previous = await classicGeometry(safari, phone(390, 844));
    await start(page, { tap: true });
    await inspectTouch(page, true);
    await expectClassicGeometry(page, previous);
    await expectMusic(page);
    await page.locator(touch('attack')).tap();
    await screenshot(page, 'webkit-phone');
  }),
  scenario(desktop, 'offline', { viewport: { width: 1024, height: 720 } }, async page => {
    await page.route(/^https?:/, route => route.abort());
    await start(page, { url: pathToFileURL('/tmp/starhop-classic/星跃远征.html').href });
    await expectMusic(page);
    await page.keyboard.press('Space');
    await screenshot(page, 'offline');
  }),
]);
await desktop.close();
await safari.close();
assert(results.every(result => result.passed), `${results.filter(result => !result.passed).length} playtest scenarios failed`);
