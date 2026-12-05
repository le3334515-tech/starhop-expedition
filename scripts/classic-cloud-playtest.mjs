import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { chromium, webkit, expect } from '@playwright/test';

const classic = 'http://127.0.0.1:4173/classic/index.html';
const hint = '#first-run-hint';
const touch = action => `[data-touch="${action}"]`;
const results = [];

async function screenshot(page, name) {
  await page.screenshot({ path: `evidence/${name}.png`, timeout: 6000 });
}

async function scenario(browser, name, options, play) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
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

async function start(page, { url = classic, tap = false } = {}) {
  const press = locator => tap ? locator.tap() : locator.click();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveTitle(/v5\.2\.18/);
  await press(page.locator('#menu-screen [data-action="start"]'));
  const details = page.locator('#dialog[open] .guide-reference');
  await expect(details).toBeVisible();
  assert.equal(await details.getAttribute('open'), null);
  const confirm = page.locator('#dialog[open] [data-action="confirm-start"]');
  await expect(confirm).toBeInViewport();
  await press(confirm);
  await press(page.locator('[data-story-close]'));
  await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'playing');
}

async function inspectTouch(page, rotated) {
  await expect(page.locator('body')).toHaveClass(rotated ? /mobile-playing.*virtual-landscape/ : /mobile-playing/);
  if (!rotated) await expect(page.locator('body')).not.toHaveClass(/virtual-landscape/);
  for (const action of ['move', 'attack', 'jump', 'guard', 'dash', 'overdrive']) await expect(page.locator(touch(action))).toBeVisible();
  await expect(page.locator(touch('jump'))).toHaveAttribute('data-touch-label', '跳');
  await expect(page.locator(touch('attack'))).toHaveAttribute('data-touch-label', '攻');
  const layout = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#touch-controls [data-touch]')];
    return buttons.map(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      const center = document.elementFromPoint(x + width / 2, y + height / 2);
      return { name: button.dataset.touch, x, y, width, height,
        hit: center?.closest('[data-touch]') === button, top: center?.closest('button')?.outerHTML.slice(0, 130),
        inside: x >= -1 && y >= -1 && x + width <= innerWidth + 1 && y + height <= innerHeight + 1,
      };
    });
  });
  for (const [idx, rect] of layout.entries()) {
    assert(rect.hit && rect.inside && Math.min(rect.width, rect.height) >= 42, JSON.stringify(rect));
    for (const other of layout.slice(0, idx)) {
      assert(rect.x + rect.width <= other.x + 1 || other.x + other.width <= rect.x + 1 ||
        rect.y + rect.height <= other.y + 1 || other.y + other.height <= rect.y + 1,
        `${rect.name} overlaps ${other.name}: ${JSON.stringify(layout)}`);
    }
  }
}

async function gameplayTouch(page, context, rotated) {
  const point = async (selector, id, delta = 0) => {
    const r = await page.locator(selector).boundingBox();
    assert(r);
    return { id, x: r.x + r.width * (.5 + (rotated ? 0 : delta)), y: r.y + r.height * (.5 + (rotated ? delta : 0)) };
  };
  const client = await context.newCDPSession(page);
  const send = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  const move = await point(touch('move'), 1, .28);
  const jump = await point(touch('jump'), 2);
  const attack = await point(touch('attack'), 3);
  await expect(page.locator(hint)).toContainText('摇杆');
  await send('touchStart', move);
  await expect(page.locator(hint)).toContainText('跳过高台');
  await send('touchStart', move, jump);
  await expect(page.locator(touch('move'))).toHaveClass(/pressed/);
  await expect(page.locator(touch('jump'))).toHaveClass(/pressed/);
  await expect(page.locator(hint)).toContainText('击退守卫');
  await send('touchStart', move, jump, attack);
  await expect(page.locator(touch('attack'))).toHaveClass(/pressed/);
  await expect(page.locator(hint)).toContainText('前往星门');
  await send('touchCancel');
  await expect(page.locator('#touch-controls .pressed')).toHaveCount(0);
  assert.equal(await page.evaluate(() => localStorage.getItem('starhop.intro.v1.complete')), '1');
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
    await start(page);
    await expect(page.locator(hint)).toContainText('移动');
    await page.keyboard.down('KeyD');
    await expect(page.locator(hint)).toContainText('跳过高台');
    await page.keyboard.down('Space');
    await expect(page.locator(hint)).toContainText('击退守卫');
    await page.keyboard.up('Space');
    await page.keyboard.up('KeyD');
    await page.keyboard.press('KeyJ');
    await expect(page.locator(hint)).toContainText('前往星门');
    await expect(page.locator('#touch-controls')).toBeHidden();
    await screenshot(page, 'desktop');
    await page.keyboard.press('Escape');
    await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'paused');
    await page.keyboard.press('Escape');
    await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'playing');
    await start(page);
    await expect(page.locator(hint)).toBeHidden();
  }),
  scenario(desktop, 'phone-landscape', phone(844, 390), async (page, ctx) => {
    await start(page, { tap: true });
    await inspectTouch(page, false);
    await screenshot(page, 'phone-landscape');
    await gameplayTouch(page, ctx, false);
  }),
  scenario(desktop, 'phone-rotated', phone(390, 844), async (page, ctx) => {
    await start(page, { tap: true });
    await inspectTouch(page, true);
    await screenshot(page, 'phone-rotated');
    await gameplayTouch(page, ctx, true);
  }),
  scenario(desktop, 'compact-saved-layout', phone(568, 320), async page => {
    await page.addInitScript(() => {
      const locations = Object.fromEntries(['move', 'attack', 'jump', 'dash', 'guard', 'overdrive'].map(action => [action, { x:50, y:50 }]));
      localStorage.setItem('starhop.touch.v1', JSON.stringify({ v:1, scale:1.4, opacity:.8, positions:{ landscape:locations, portrait:{} } }));
    });
    await start(page, { tap: true });
    await inspectTouch(page, false);
    await screenshot(page, 'compact-saved-layout');
  }),
  scenario(safari, 'webkit-phone', phone(390, 844), async page => {
    await start(page, { tap: true });
    await inspectTouch(page, true);
    await page.locator(touch('attack')).tap();
    await screenshot(page, 'webkit-phone');
  }),
  scenario(desktop, 'offline', { viewport: { width: 1024, height: 720 } }, async page => {
    await page.route(/^https?:/, route => route.abort());
    await start(page, { url: pathToFileURL('/tmp/starhop-classic/星跃远征.html').href });
    await expect(page.locator(hint)).toContainText('移动');
    await page.keyboard.press('Space');
    await screenshot(page, 'offline');
  }),
]);
await desktop.close();
await safari.close();
assert(results.every(result => result.passed), `${results.filter(result => !result.passed).length} playtest scenarios failed`);
