import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const head = readFileSync(new URL('../src/js/head.js', import.meta.url), 'utf8')
  .replace(/\/\* @(project|en|ko)-only \*\/[\s\S]*?\/\* @end-\1-only \*\//g, '');
const expectedFonts = ['400 1em "Geist Variable"', '700 1em "Geist Variable"', '400 1em "Geist Mono"'];

function page({ painted = false, cached = false, fontAPI = true, promise = true, paintTiming = true, boxes = null } = {}) {
  const classes = new Set();
  const storage = new Map(cached ? [['cc-geistfont', '1']] : []);
  const listeners = new Map();
  const timers = [];
  const frames = [];
  const requests = [];
  let paintObserver;
  let disconnected = false;
  const document = { documentElement: { classList: {
    add: (name) => classes.add(name),
    remove: (name) => classes.delete(name),
  } } };
  if (fontAPI) {
    document.fonts = {
      load: (font) => new Promise((resolve, reject) => requests.push({ font, resolve, reject })),
    };
  }
  const window = {
    localStorage: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    },
    Promise: promise ? Promise : undefined,
    addEventListener: (name, callback) => listeners.set(name, callback),
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    requestAnimationFrame: (callback) => frames.push(callback),
  };
  if (boxes) {
    document.body = {
      querySelectorAll: () => boxes.map(({ before, after, display = 'block' }) => ({
        display,
        getBoundingClientRect() {
          const [left, top, width, height] = classes.has('geist-font') ? after : before;
          return { left, top, width, height, right: left + width, bottom: top + height };
        },
      })),
    };
    window.innerWidth = 400;
    window.innerHeight = 800;
    window.getComputedStyle = (element) => ({ display: element.display });
  }
  if (paintTiming) {
    window.performance = { getEntriesByName: (name) => name === 'first-contentful-paint' && painted ? [{}] : [] };
    window.PerformanceObserver = class {
      static supportedEntryTypes = ['paint'];
      constructor(callback) { paintObserver = callback; }
      observe(options) { assert.equal(options.type, 'paint'); assert.equal(options.buffered, true); }
      disconnect() { disconnected = true; }
    };
  }
  runInNewContext(head, { document, window });
  return {
    classes, storage, frames, timers, requests,
    load() { listeners.get('load')?.(); },
    paint(name) { paintObserver({ getEntriesByName: (entry) => name === entry ? [{}] : [] }); },
    disconnected: () => disconnected,
  };
}

test('a first visit waits for load, contentful paint, and all three font loads', async () => {
  const p = page();
  assert.ok(p.classes.has('js'));
  assert.ok(!p.classes.has('reveal-ready'));
  assert.ok(!p.classes.has('geist-font'));
  assert.equal(p.requests.length, 0);
  p.load();
  p.paint('first-paint');
  assert.equal(p.timers.length, 0);
  p.paint('first-contentful-paint');
  assert.ok(p.disconnected());
  const timer = p.timers.shift();
  assert.equal(timer.delay, 0);
  timer.callback();
  assert.deepEqual(p.requests.map(({ font }) => font), expectedFonts);
  p.requests[0].resolve();
  p.requests[1].resolve();
  await setImmediate();
  assert.ok(!p.classes.has('geist-font'));
  assert.ok(!p.storage.has('cc-geistfont'));
  p.requests[2].resolve();
  await setImmediate();
  assert.ok(p.classes.has('geist-font'));
  assert.equal(p.storage.get('cc-geistfont'), '1');
});

test('a rejected font load still activates the normal font stack', async () => {
  const p = page({ painted: true });
  p.load();
  p.timers.shift().callback();
  p.requests[1].reject(new Error('font unavailable'));
  await setImmediate();
  assert.ok(p.classes.has('geist-font'));
  assert.equal(p.storage.get('cc-geistfont'), '1');
});

test('cached visits and browsers without the font API or Promise switch immediately', () => {
  for (const options of [{ cached: true }, { fontAPI: false }, { promise: false }]) {
    const p = page(options);
    assert.ok(p.classes.has('geist-font'));
    p.load();
    assert.equal(p.requests.length, 0);
    assert.equal(p.timers.length, 0);
  }
});

test('browsers without paint timing wait for a fallback frame after load', () => {
  const p = page({ paintTiming: false });
  p.load();
  p.frames.shift()();
  assert.equal(p.requests.length, 0);
  p.frames.shift()();
  assert.deepEqual(p.requests.map(({ font }) => font), expectedFonts);
  assert.ok(!p.classes.has('geist-font'));
});

async function firstVisit(boxes) {
  const p = page({ painted: true, boxes });
  p.load();
  p.timers.shift().callback();
  for (const request of p.requests) request.resolve();
  await setImmediate();
  assert.equal(p.storage.get('cc-geistfont'), '1');
  return p;
}

test('movement under 3 px keeps the font switch', async () => {
  const p = await firstVisit([{ before: [0, 0, 400, 800], after: [0, 2.99, 400, 800] }]);
  assert.ok(p.classes.has('geist-font'));
  assert.ok(!p.classes.has('geist-later'));
});

test('visible movement at and above 3 px defers the switch until the next visit', async () => {
  for (const dx of [3, 40]) {
    const boxes = [{ before: [0, 0, 400, 800], after: [dx, 0, 400, 800] }];
    const p = await firstVisit(boxes);
    assert.ok(!p.classes.has('geist-font'));
    assert.ok(p.classes.has('geist-later'));
    const next = page({ cached: p.storage.get('cc-geistfont') === '1', boxes });
    assert.ok(next.classes.has('geist-font'));
    assert.ok(!next.classes.has('geist-later'));
    assert.equal(next.requests.length, 0);
  }
});

test('off-screen, inline, and empty boxes do not defer the switch', async () => {
  const p = await firstVisit([
    { before: [0, 801, 400, 800], after: [0, 100, 400, 800] },
    { before: [0, 0, 400, 400], after: [0, 200, 400, 400], display: 'inline-block' },
    { before: [20, 20, 0, 0], after: [120, 120, 400, 400] },
  ]);
  assert.ok(p.classes.has('geist-font'));
  assert.ok(!p.classes.has('geist-later'));
});

test('the impact area is the clipped union of the two boxes', async () => {
  const p = await firstVisit([{ before: [-120, 0, 200, 100], after: [-100, 0, 200, 100] }]);
  assert.ok(p.classes.has('geist-font'));
  const disjoint = await firstVisit([{ before: [0, 100, 10, 20], after: [120, 100, 10, 20] }]);
  assert.ok(disjoint.classes.has('geist-font'));
});
