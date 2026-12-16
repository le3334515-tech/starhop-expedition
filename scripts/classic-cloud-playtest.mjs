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

async function start(page, { url = classic, tap = false, captureGuide, title = /v5\.2\.22/ } = {}) {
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
  await expect.poll(() => page.evaluate(() => window.scoreProbe.tracks.some(track => track.running && Math.abs(track.duration - 68.58) < .10)), { timeout: 12000 }).toBe(true);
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
    'mist-pass': 68.58, 'warden-road': 42.23, 'court-drill': 34.31,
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
  const targetWep = await page.locator('.hud-weapon:not(.equipped)').first().getAttribute('data-weapon');
  const targetSel = `.hud-weapon[data-weapon="${targetWep}"]`;
  const sw = await point(targetSel, 5);
  await send('touchStart', move);
  await send('touchStart', move, sw);
  await send('touchEnd', sw);
  await expect(page.locator(targetSel)).toHaveClass(/equipped/);
  await expect(page.locator(touch('move'))).toHaveClass(/pressed/);
  await send('touchEnd');
  // A second touch should pause without releasing the movement finger first.
  const pauseTouch = await point('.hud-pause', 4);
  const shell = page.locator('#game-shell');
  await send('touchStart', move);
  await send('touchStart', move, pauseTouch);
  const off = { ...pauseTouch, x: pauseTouch.x - 70, y: pauseTouch.y + (rotated ? -80 : 80) };
  await send('touchMove', move, off);
  await send('touchEnd', off);
  await send('touchEnd');
  await expect(shell).toHaveAttribute('data-phase', 'playing');
  await send('touchStart', move);
  await send('touchStart', move, pauseTouch);
  await send('touchCancel');
  await expect(shell).toHaveAttribute('data-phase', 'playing');
  await send('touchStart', move);
  await expect(page.locator(touch('move'))).toHaveClass(/pressed/);
  await send('touchStart', move, pauseTouch);
  await send('touchEnd', pauseTouch);
  await expect(shell).toHaveAttribute('data-phase', 'paused');
  await expect(page.locator('#touch-controls .pressed')).toHaveCount(0);
  const resumeSelector = '#phase-screen [data-action="pause"]';
  await page.locator(resumeSelector).click({ trial: true });
  const resume = await point(resumeSelector, 6);
  await send('touchStart', move, resume);
  await send('touchEnd', resume);
  await expect(shell).toHaveAttribute('data-phase', 'playing');
  await send('touchEnd');
  await expect(page.locator('#touch-controls .pressed')).toHaveCount(0);
  await expect(page.locator(touch('jump'))).toBeVisible();
  await page.locator('.hud-pause').tap();
  await expect(page.locator('#touch-controls')).toBeHidden();
  await page.locator('#phase-screen [data-action="pause"]').tap();
  await expect(page.locator(touch('jump'))).toBeVisible();
  await expect(page.locator('#touch-controls .pressed')).toHaveCount(0);
}

async function prepareCoopPreview(page) {
  await page.goto('http://127.0.0.1:4174/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#menu-screen [data-action="start"]')).toBeEnabled({ timeout: 20000 });
  await page.evaluate(() => {
    const { engine, story, artLoadState } = window.__STARHOP__;
    if (artLoadState().failed.length) throw new Error('Some fight sprites did not load');
    story.update = () => {};
    const gameUpdate = engine.update.bind(engine);
    engine.update = () => {}; // Step gameplay manually and let the normal canvas loop draw each beat.
    const input = { left:false, right:false, jumpPressed:false, jumpHeld:false, attackPressed:false, attackHeld:false,
      dashPressed:false, interactPressed:false, overdrivePressed:false };
    const step = seconds => {
      for (let i = 0; i < Math.ceil(seconds * 120); i++) gameUpdate(1 / 120, input);
    };
    const enter = (room, size = 4) => {
      engine.startCoop({ seed:42, modifier:'standard', weapon:'blade', character:'traveller' }, size);
      engine.forceCoopRoom(room);
      const state = engine.state;
      state.announcementTimer = 0;
      state.transition = 0;
      Object.assign(state.hero, { hp:20, maxHp:20, invincible:0, grounded:true, y:412 });
      return state;
    };
    window.fightPreview = { enter, step };
  });
}

async function checkEliteAttacks(page) {
  await prepareCoopPreview(page);
  const before = await page.evaluate(() => {
    const { enter, step } = window.fightPreview;
    const state = enter(10);
    const guard = state.enemies.find(enemy => enemy.variant === 'court-vanguard');
    const executioner = state.enemies.find(enemy => enemy.variant === 'court-executioner');
    Object.assign(executioner, { x:768, originX:768, y:448 - executioner.h });
    state.enemies = [guard, executioner];
    for (const enemy of state.enemies) Object.assign(enemy, { aiCount:1, attackCooldown:0 });
    state.hero.x = 538;
    state.cameraX = 190;
    step(.20);
    return state.enemies.map(enemy => ({ hp:enemy.hp, mode:enemy.aiMode, beats:enemy.courtPlan?.beats }));
  });
  assert.deepEqual(before.map(guard => guard.mode), ['windup', 'windup']);
  assert.deepEqual(before.map(guard => guard.beats), [3, 4]);
  assert(Math.abs(before[0].hp - 887.2) < .01 && Math.abs(before[1].hp - 690.4) < .01, JSON.stringify(before));
  await expect(page.locator('#game-shell')).toHaveAttribute('data-phase', 'playing');
  await screenshot(page, 'courtyard-windup');
  for (const [style, image] of [['court-aftershock', 'courtyard-quake'], ['court-crosscut', 'courtyard-crosscut']]) {
    const hit = await page.evaluate(style => {
      const { engine } = window.__STARHOP__;
      for (let frame = 0; frame < 210; frame++) {
        if (engine.state.projectiles.some(p => p.life > 0 && p.style === style && !p.delay)) return true;
        window.fightPreview.step(1 / 120);
      }
      return false;
    }, style);
    assert(hit, `${style} did not reach its active frames`);
    await screenshot(page, image);
  }
}

async function checkWardenAttacks(page, mobile = false) {
  await prepareCoopPreview(page);
  const fan = await page.evaluate(() => {
    const { enter, step } = window.fightPreview;
    const state = enter(11);
    state.hero.x = 820;
    state.cameraX = 480;
    Object.assign(state.boss, { active:true, mode:'idle', timer:0, attackCount:1 });
    step(.23);
    return { hp:state.boss.hp, intent:state.boss.intent, mode:state.boss.mode };
  });
  assert.deepEqual(fan, { hp:13129, intent:'blade-fan', mode:'windup' });
  await expect(page.locator('#boss-hud')).toBeVisible();
  await expect(page.locator('#boss-hud')).toHaveAttribute('aria-label', /13129\/13129/);
  if (!mobile) await screenshot(page, 'warden-fan-windup');
  const blades = await page.evaluate(() => {
    window.fightPreview.step(.72);
    return window.__STARHOP__.engine.state.projectiles.filter(p => p.style === 'warden-fan').length;
  });
  assert.equal(blades, 6);
  if (!mobile) await screenshot(page, 'warden-fan-strike');
  const seals = await page.evaluate(() => {
    const { enter, step } = window.fightPreview;
    const state = enter(11);
    state.hero.x = 846;
    state.cameraX = 506;
    Object.assign(state.boss, { active:true, mode:'idle', timer:0, attackCount:1,
      phase:2, form:2, hp:11264, maxHp:11264 });
    step(.90);
    return state.projectiles.filter(p => p.style === 'warden-seal').map(p => ({ x:p.x, w:p.w, delay:p.delay }));
  });
  assert.equal(seals.length, 6);
  assert(seals.every(seal => seal.delay > 0));
  assert(seals.slice(1).every((seal, index) => seal.x - seals[index].x - seals[index].w >= 28));
  if (mobile) await inspectTouch(page, false);
  await screenshot(page, mobile ? 'warden-seal-touch-warning' : 'warden-seal-warning');
  await page.evaluate(() => window.fightPreview.step(.27));
  const active = await page.evaluate(() => window.__STARHOP__.engine.state.projectiles.filter(p => p.style === 'warden-seal' && p.delay === 0).length);
  assert.equal(active, 3);
  await screenshot(page, mobile ? 'warden-seal-touch-strike' : 'warden-seal-strike');
}

// Reproduce the pre-fix failure from the published v5.2.22 entry (blob 4c8ac45).
// Keep the old markup in this fixture so the regression never needs a network request.
const originalEntry = "<!doctype html>\n<html lang=\"zh-CN\">\n  <head>\n    <meta charset=\"UTF-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, viewport-fit=cover\" />\n    <meta name=\"theme-color\" content=\"#101b23\" />\n    <meta name=\"description\" content=\"星跃远征：六位旅人各携三件兵器。体验八境单人远征、双人幽影竞速，或与好友组成四人队伍闯过十二境。\" />\n    <title>星跃远征 v5.2.22 · 玄阙同征</title>\n    <link rel=\"icon\" type=\"image/svg+xml\" href=\"./favicon.svg\" />\n    <script type=\"module\" crossorigin src=\"./assets/index-CQdg2Kv0.js\"></script>\n    <link rel=\"stylesheet\" crossorigin href=\"./assets/index-BIySs9Pt.css\">\n  </head>\n  <body>\n    <div id=\"app\"></div>\n  </body>\n</html>\n";
async function checkBootRecovery(page) {
  const entry = classic + '?v=5.2.22';
  const block = route => route.request().resourceType() === 'script'
    ? route.abort('failed') : route.continue();
  await page.route('**/*', block);
  await page.route(classic + '?v=5.2.22', route => route.fulfill({
    status: 200, contentType: 'text/html; charset=utf-8', body: originalEntry
  }), { times: 1 });
  await page.goto(entry);
  await expect(page.locator('#app')).toBeEmpty();
  assert.equal((await page.locator('body').innerText()).trim(), '');
  console.log('REPRO original HTML renders a blank page when the module is blocked');
  await page.reload();
  const warning = page.locator('#app [role="alert"]');
  await expect(warning).toBeVisible();
  await expect(warning.getByRole('link', {name:'下载离线版'})).toHaveAttribute('href',
    'https://le3334515-tech.github.io/starhop-expedition/classic/offline-v5.2.22.zip');
  await screenshot(page, 'boot-recovery');
  await page.unroute('**/*', block);
  await warning.getByRole('button', {name:'重新加载'}).click();
  await expect(page.locator('#menu-screen [data-action="start"]')).toBeVisible({timeout:20000});
  await expect(warning).toHaveCount(0);
  assert.equal(page.url(), entry);
}
async function checkLocalEntry(page) {
  await page.goto(pathToFileURL(process.cwd() + '/classic/index.html').href);
  const warning = page.locator('#app [role="alert"]');
  await expect(warning).toBeVisible();
  await expect(warning.getByRole('link', {name:'打开在线版'})).toHaveAttribute('href',
    'https://le3334515-tech.github.io/starhop-expedition/classic/?v=5.2.22');
  await screenshot(page, 'local-web-entry');
}

const desktop = await chromium.launch();
const safari = await webkit.launch();
const phone = (width, height) => ({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
await Promise.all([
  scenario(desktop, 'courtyard', { viewport: { width: 1280, height: 800 } }, checkEliteAttacks),
  scenario(desktop, 'warden', { viewport: { width: 1280, height: 800 } }, page => checkWardenAttacks(page)),
  scenario(desktop, 'warden-phone', phone(844, 390), page => checkWardenAttacks(page, true)),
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
await scenario(desktop, 'offline-multitouch', phone(844, 390), async (page, context) => {
  await page.route(/^https?:/, route => route.abort());
  await start(page, { url: pathToFileURL('/tmp/starhop-classic/星跃远征.html').href, tap: true });
  await gameplayTouch(page, context, false);
  await screenshot(page, 'offline-multitouch');
});
await scenario(desktop, 'source-multitouch', phone(844, 390), async (page, context) => {
  await start(page, { url: 'http://127.0.0.1:4174/', tap: true });
  await gameplayTouch(page, context, false);
  await screenshot(page, 'source-multitouch');
});
await scenario(desktop, 'boot-recovery', phone(844, 390), checkBootRecovery);
await scenario(desktop, 'local-web-entry', { viewport: { width: 1024, height: 720 } }, checkLocalEntry);
await desktop.close();
await safari.close();
assert(results.every(result => result.passed), `${results.filter(result => !result.passed).length} playtest scenarios failed`);
