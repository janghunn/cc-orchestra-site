// Browser QA over the local static server (scripts/serve.mjs) with Playwright and the system Chrome.
// Usage: node scripts/browser-qa.mjs [--only ID,ID] [--shots DIR]
// Env: DIST (default dist), CHROME_PATH (default /usr/bin/google-chrome).
// Content pages: /, /ko/ (project), /cc-orch/, /ko/cc-orch/ (overview), /cc-orch/workflow/, /ko/cc-orch/workflow/,
// /cc-orch/guide/, /ko/cc-orch/guide/, /cc-doc/, /ko/cc-doc/. Redirect pages: /workflow/, /guide/, /ko/workflow/,
// /ko/guide/ (only opened by the redirects check). Checks (light + dark, every content page, 390 + 1440 px unless noted):
//   layout    no horizontal scroll (before and after scrolling through the page); the theme applied;
//             inside <main>: workflow pages a[href="../"], guide pages a[href="../"] and a[href="../workflow/"], cc-doc
//             pages a[href="../"] and a[href="../#compare"], visible (non-zero box) and focusable; at 390 px the top bar
//             (header[data-pk="site-header"]) is at most 64 px high
//   shell     the brand link (header[data-pk="site-header"] a[data-pk="brand"]) to the same-language project page and, inside nav.sn-eds, a link
//             to each edition overview, visible and focusable; cc-orch pages: the three nav.sn-pages tabs too
//   targets   (light only) every displayed link in header[data-pk="site-header"], .sn-sub and .sn-foot is at least 44 px high
//   axe       axe-core: 0 violations
//   motion    prefers-reduced-motion: reduce -> document.getAnimations().length === 0 after load,
//             after scrolling, and after a runtime switch to reduce
//   keyboard  every control inside a figure is reached with Tab and changes the figure when operated
//             with the keyboard alone; every interactive figure has a text twin; overview and workflow pages
//             have at least one figure with controls (the project, guide and cc-doc pages have no figure); the
//             workflow pages have fig-loop
//   loop-motion  workflow pages, motion enabled: fig-loop Run (keyboard) autoplays (>= 2 stage changes
//             within 2 x data-interval) and reads Pause; Pause, the global "Pause motion" button and a
//             runtime switch to prefers-reduced-motion: reduce each stop it for 2 intervals
//   fonts     Geist loads after first contentful paint on the first visit; on return geist-font is set
//             by DOMContentLoaded and Geist leads the prose font stack. SCDream loads only on KO pages.
//   contrast  rendered foreground and backdrop, 4.5:1 for text and 3:1 for large text
//   figures   differential controller traces and text equivalents against the frozen baseline
//   prefix    all routes and same-origin requests remain under the Pages project prefix
//   clearance overview EN and KO, 1440 px: top bar and sub-bar are sticky, and after opening #gates the section's
//             heading top is at or below the bottom of the sticky block
//   editions  project pages, 390 + 1440 px: the cc-orch and cc-doc edition links (keyboard) land on the same-language
//             edition overview
//   redirects each old address ends on its new one (/workflow/ -> /cc-orch/workflow/, ... and
//             /workflow/?lang=en#tips -> /cc-orch/workflow/?lang=en#tips)
//   fragments /#how -> /cc-orch/#how, /#how-title -> /cc-orch/#how-title, /ko/#faq -> /ko/cc-orch/#faq; /#compare and
//             /#main stay on /; /cc-doc/#tbl-editions shows that element in the viewport below the sticky block
//             (390 + 1440 px); on the open project page (EN, KO) setting location.hash to #how in the same tab ends
//             on the same-language cc-orch/#how, and #compare stays
//   focus-ring  a link reached with Tab is :focus-visible with an outline; its ring box (box + outline-offset + width)
//             lies inside the padding box of each ancestor up to .sn-sub or header[data-pk="site-header"] with overflow not visible; at
//             20 points on the stroke's middle (5 per edge; off-viewport points skipped, 0 sampled = FAIL) elementsFromPoint
//             lists nothing above the link (or an ancestor or descendant of it) in a sticky/fixed non-ancestor box;
//             scope: nav.sn-pages tabs on the cc-orch pages, displayed nav.sn-eds links on every page in all cells
//   saved-lang with Korean saved by the EN project page's language link, each EN content URL ends on its KO twin and
//             /#how on /ko/cc-orch/#how; each EN content URL with ?lang=en stays EN
//   requests  every request the browser makes stays on the server origin
// Prints "BROWSER <check> PASS|FAIL <detail>". Exit 0 all PASS, 1 any FAIL, 77 environment
// unavailable (no Chrome, or no loopback socket).
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.resolve(ROOT, process.env.DIST || 'dist');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const [flag, value] = process.argv.slice(i, i + 2);
  if (!['--only', '--shots'].includes(flag) || !value || value.startsWith('--') || options.has(flag)) {
    throw new Error('usage: browser-qa.mjs [--only ID,ID] [--shots DIR]');
  }
  options.set(flag, value);
}
const SHOTS = options.has('--shots') ? path.resolve(options.get('--shots')) : null;
if (SHOTS && fs.lstatSync(SHOTS, { throwIfNoEntry: false })) throw new Error(`screenshots directory already exists: ${SHOTS}`);
const ONLY = options.has('--only') ? new Set(options.get('--only').split(',')) : null;
const checks = new Set('layout shell targets axe motion keyboard loop-motion font fonts contrast clearance editions redirects fragments focus-ring saved-lang requests figures prefix'.split(' '));
if (ONLY && [...ONLY].some((name) => !checks.has(name))) throw new Error('unknown browser check in --only');
const want = (c) => ONLY ? ONLY.has(c) || (c === 'fonts' && ONLY.has('font')) : !SHOTS;

const results = [];
const report = (check, ok, detail) => {
  results.push(ok);
  console.log(`BROWSER ${check} ${ok ? 'PASS' : 'FAIL'} ${detail}`);
};

if (!fs.existsSync(CHROME)) {
  console.log(`BROWSER SKIP no Chrome at ${CHROME}`);
  process.exit(77);
}
const { chromium } = await import('playwright-core');
const { default: AxeBuilder } = await import('@axe-core/playwright');

let server;
try {
  server = await startServer(DIST);
} catch (e) {
  if (/EPERM|EACCES|EADDRNOTAVAIL/.test(String(e.code || e.message))) {
    console.log(`BROWSER SKIP cannot listen on loopback: ${e.code || e.message}`);
    process.exit(77);
  }
  throw e;
}
const ORIGIN = new URL(server.url).origin;
// the EN route of each page kind below the server root (the KO twin is ko/<route>)
const ROUTES = { project: '', overview: 'cc-orch/', workflow: 'cc-orch/workflow/', guide: 'cc-orch/guide/', doc: 'cc-doc/' };
// [tag, lang, url, page kind: project | overview | workflow | guide | doc]
const PAGES = Object.entries(ROUTES).flatMap(([kind, r]) => [
  ['/' + r, 'en', server.url + r, kind],
  ['/ko/' + r, 'ko', server.url + 'ko/' + r, kind],
]);
// same-language link targets on each page kind (KO pages use the same values inside /ko/)
const LINKS = {
  project: { project: './', overview: 'cc-orch/', workflow: 'cc-orch/workflow/', guide: 'cc-orch/guide/', doc: 'cc-doc/' },
  overview: { project: '../', overview: './', workflow: 'workflow/', guide: 'guide/', doc: '../cc-doc/' },
  workflow: { project: '../../', overview: '../', workflow: './', guide: '../guide/', doc: '../../cc-doc/' },
  guide: { project: '../../', overview: '../', workflow: '../workflow/', guide: './', doc: '../../cc-doc/' },
  doc: { project: '../', overview: '../cc-orch/', workflow: '../cc-orch/workflow/', guide: '../cc-orch/guide/', doc: './' },
};
const ORCH_KINDS = new Set(['overview', 'workflow', 'guide']);
// links inside <main> each page kind must offer visible and focusable at every width (inside <main> only: the shared
// tabs and sitemap carry the same hrefs; the shell links are checked by "shell")
const NAV_LINKS = { project: [], overview: [], workflow: ['../'], guide: ['../', '../workflow/'], doc: ['../', '../#compare'] };
// page kinds that must have at least one figure with controls
const FIGURE_KINDS = new Set(['overview', 'workflow']);
// fig-loop button labels, from the workflow content (the template prints them verbatim)
const LOOP_LABELS = Object.fromEntries(
  ['en', 'ko'].map((l) => {
    const f = path.join(ROOT, `content/workflow.${l}.json`);
    const loop = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).loop || {} : {};
    return [l, { run: loop.run, pause: loop.pause }];
  }),
);
const THEMES = ['light', 'dark'];
const WIDTHS = [390, 1440];

let browser, baselineServer, baselineScratch;
const foreign = new Set();
let requestCount = 0;
function watch(ctx, origin) {
  ctx.on('request', (r) => {
    requestCount++;
    const u = r.url();
    if (/^(data|blob|about):/.test(u)) return;
    try {
      if (new URL(u).origin !== origin) foreign.add(u);
    } catch {
      foreign.add(u);
    }
  });
}
async function newPage(opts, origin = ORIGIN) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  watch(ctx, origin);
  await ctx.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    return route.abort('blockedbyclient');
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return { ctx, page, errors };
}
async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(innerHeight * 0.8));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    scrollTo(0, 0);
  });
}
const settle = (page, ms = 800) => page.waitForTimeout(ms);

try {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--headless=new', '--no-sandbox', '--disable-gpu'],
  });

  if (SHOTS) await captureShots();
  if (want('figures') || want('saved-lang')) {
    baselineScratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-browser-baseline-'));
    const baselineDist = path.join(baselineScratch, 'dist');
    execFileSync('python3', ['scripts/content_diff.py', '--build-baseline', baselineDist],
      { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    baselineServer = await startServer(baselineDist);
  }
  if (want('figures')) await checkFigures();
  if (want('prefix')) await checkPrefix();

  // ---- layout + shell + targets + axe -------------------------------------------------------
  if (want('layout') || want('shell') || want('targets') || want('axe') || want('contrast')) {
    for (const [name, lang, url, kind] of PAGES) {
      for (const theme of THEMES) {
        for (const width of WIDTHS) {
          const tag = `${name} ${theme}/${width}`;
          const { ctx, page, errors } = await newPage({ viewport: { width, height: 844 }, colorScheme: theme, reducedMotion: 'reduce' });
          try {
            await visitWithGeist(page, url, lang);
            const overflow = () =>
              page.evaluate(() => ({
                sw: document.documentElement.scrollWidth,
                cw: document.documentElement.clientWidth,
              }));
            const o1 = await overflow();
            await scrollThrough(page);
            await settle(page);
            const o2 = await overflow();
            const dark = await page.evaluate(() => {
              const ctx = document.createElement('canvas').getContext('2d');
              ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
              ctx.fillRect(0, 0, 1, 1);
              const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
              return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
            });
            if (want('contrast')) {
              const { checked, failures } = await page.evaluate(renderedContrast);
              report('contrast', checked > 0 && failures.length === 0,
                `${tag}: ${checked} text runs checked, ${failures.length} failed${failures.length ? ' (' + failures.slice(0, 4).join('; ') + ')' : ''}`);
            }
            if (want('layout')) {
              const ok = o1.sw <= o1.cw && o2.sw <= o2.cw && dark === (theme === 'dark') && errors.length === 0;
              report(
                'layout',
                ok,
                `${tag}: scrollWidth ${o2.sw} <= clientWidth ${o2.cw}; theme ${dark ? 'dark' : 'light'}` +
                  (errors.length ? `; page errors: ${errors.slice(0, 3).join(' | ')}` : ''),
              );
              for (const href of NAV_LINKS[kind]) {
                // workflow and guide pages link to the cc-orch overview (guide also to the workflow page), cc-doc pages to the project page and its comparison
                const link = await page.evaluate((href) => {
                  const all = [...document.querySelectorAll(`main a[href="${href}"]`)];
                  const ok = all.filter((a) => {
                    const r = a.getBoundingClientRect();
                    if (!a.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !(r.width > 0 && r.height > 0)) return false;
                    a.focus();
                    const focused = document.activeElement === a && a.tabIndex >= 0;
                    a.blur();
                    return focused;
                  });
                  return { total: all.length, ok: ok.length };
                }, href);
                report('layout', link.ok > 0, `${tag}: ${link.ok} of ${link.total} main a[href="${href}"] visible and focusable`);
              }
              if (width === 390) {
                const h = await page.evaluate(() => document.querySelector('header[data-pk="site-header"]')?.getBoundingClientRect().height ?? null);
                report('layout', h !== null && h <= 64, `${tag}: top bar ${h === null ? 'MISSING (header[data-pk="site-header"])' : `${Math.round(h * 10) / 10} px high`} (max 64)`);
              }
            }
            if (want('shell')) {
              const L = LINKS[kind];
              const abs = (h) => new URL(h, url).href;
              const wantLinks = {
                brand: abs(L.project),
                eds: [abs(L.overview), abs(L.doc)],
                tabs: ORCH_KINDS.has(kind) ? [abs(L.overview), abs(L.workflow), abs(L.guide)] : [],
              };
              const got = await page.evaluate((w) => {
                const usable = (a) => {
                  const r = a.getBoundingClientRect();
                  if (!a.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !(r.width > 0 && r.height > 0)) return false;
                  a.focus();
                  const focused = document.activeElement === a && a.tabIndex >= 0;
                  a.blur();
                  return focused;
                };
                const count = (sel, href) => [...document.querySelectorAll(sel)].filter((a) => a.href === href && usable(a)).length;
                return {
                  brand: count('header[data-pk="site-header"] a[data-pk="brand"]', w.brand),
                  eds: w.eds.map((h) => count('nav.sn-eds a', h)),
                  tabs: w.tabs.map((h) => count('nav.sn-pages a', h)),
                };
              }, wantLinks);
              const path_ = (h) => new URL(h).pathname;
              report('shell', got.brand > 0, `${tag}: brand link to ${path_(wantLinks.brand)} visible and focusable (${got.brand})`);
              wantLinks.eds.forEach((h, i) => report('shell', got.eds[i] > 0, `${tag}: nav.sn-eds link to ${path_(h)} visible and focusable (${got.eds[i]})`));
              wantLinks.tabs.forEach((h, i) => report('shell', got.tabs[i] > 0, `${tag}: nav.sn-pages tab to ${path_(h)} visible and focusable (${got.tabs[i]})`));
            }
            if (want('targets') && theme === 'light') {
              const t = await page.evaluate(() => {
                const missing = ['header[data-pk="site-header"]', '.sn-sub', '.sn-foot'].filter((sel) => !document.querySelector(sel));
                const shown = { 'header[data-pk="site-header"]': 0, '.sn-sub': 0, '.sn-foot': 0 };
                const small = [];
                for (const sel of Object.keys(shown)) {
                  for (const a of document.querySelectorAll(`${sel} a[href]`)) {
                    const r = a.getBoundingClientRect();
                    if (!a.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !(r.width > 0 && r.height > 0)) continue;
                    shown[sel]++;
                    if (Math.round(r.height * 100) / 100 < 44) small.push(`${sel} "${a.textContent.trim().slice(0, 24)}" ${Math.round(r.height * 10) / 10} px`);
                  }
                }
                return { missing, shown, small };
              });
              const ok = !t.missing.length && t.shown['header[data-pk="site-header"]'] > 0 && t.shown['.sn-foot'] > 0 && !t.small.length;
              report(
                'targets',
                ok,
                `${tag}: displayed links ${Object.entries(t.shown).map(([k, v]) => `${k} ${v}`).join(', ')}; ${t.small.length} below 44 px` +
                  (t.small.length ? `: ${t.small.slice(0, 5).join('; ')}` : '') +
                  (t.missing.length ? `; MISSING ${t.missing.join(', ')}` : ''),
              );
            }
            if (want('axe')) {
              const res = await new AxeBuilder({ page }).analyze();
              const v = res.violations;
              report(
                'axe',
                v.length === 0,
                `${tag}: ${v.length} violation(s)` +
                  (v.length ? ': ' + v.map((x) => `${x.id} x${x.nodes.length} (${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')})`).join('; ') : '') +
                  `, ${res.passes.length} rules passed, ${res.incomplete.length} incomplete`,
              );
            }
          } finally {
            await ctx.close();
          }
        }
      }
    }
  }

  // ---- reduced motion -----------------------------------------------------------------------
  if (want('motion')) {
    for (const [name, , url] of PAGES) {
      for (const theme of THEMES) {
        const tag = `${name} ${theme}`;
        let { ctx, page } = await newPage({ colorScheme: theme, reducedMotion: 'reduce' });
        try {
          await page.goto(url, { waitUntil: 'load' });
          await settle(page, 300);
          const a1 = await page.evaluate(() => document.getAnimations().length);
          await scrollThrough(page);
          await settle(page, 300);
          const a2 = await page.evaluate(() => document.getAnimations().length);
          report('motion', a1 === 0 && a2 === 0, `${tag} reduce: getAnimations() after load ${a1}, after scrolling ${a2}`);
        } finally {
          await ctx.close();
        }
        ({ ctx, page } = await newPage({ colorScheme: theme, reducedMotion: 'no-preference' }));
        try {
          await page.goto(url, { waitUntil: 'load' });
          await settle(page, 500);
          const before = await page.evaluate(() => document.getAnimations().length);
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await settle(page, 900);
          const after = await page.evaluate(() => document.getAnimations().length);
          report('motion', after === 0, `${tag} runtime switch to reduce: getAnimations() ${before} -> ${after}`);
        } finally {
          await ctx.close();
        }
      }
    }
  }

  // ---- keyboard ------------------------------------------------------------------------------
  if (want('keyboard')) {
    for (const [name, , url, kind] of PAGES) for (const theme of THEMES) for (const width of WIDTHS) {
      const cell = `${name} ${theme}/${width}`;
      const { ctx, page } = await newPage({ viewport: { width, height: 844 }, colorScheme: theme, reducedMotion: 'reduce' });
      try {
        await page.goto(url, { waitUntil: 'load' });
        const figs = await page.evaluate(() => {
          const FOCUSABLE = 'button, input, select, textarea, a[href], summary, [tabindex]:not([tabindex="-1"])';
          const out = [];
          document.querySelectorAll('figure').forEach((f, fi) => {
            const ctrls = [...f.querySelectorAll(FOCUSABLE)].filter((c) => !c.disabled && c.checkVisibility());
            if (!ctrls.length) return;
            f.setAttribute('data-qa-fig', String(fi));
            const ids = ctrls.map((c, ci) => {
              c.setAttribute('data-qa-ctl', `${fi}.${ci}`);
              return {
                id: `${fi}.${ci}`,
                tag: c.tagName.toLowerCase(),
                type: c.getAttribute('type') || '',
                name: c.getAttribute('name') || '',
                label: (c.getAttribute('aria-label') || c.labels?.[0]?.textContent || c.textContent || '').trim().slice(0, 40),
              };
            });
            // text twin: a table, list or <details> in the figure or referenced by aria-describedby / aria-details
            const refs = (f.getAttribute('aria-describedby') || '') + ' ' + (f.getAttribute('aria-details') || '');
            const referenced = refs.split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)).filter(Boolean);
            const twin =
              f.querySelector('table, details, ol, ul, [data-twin], .twin, .text-twin') ||
              referenced.find((r) => r.matches('table, details, ol, ul, [data-twin], .twin, .text-twin') || r.querySelector('table, ol, ul')) ||
              (f.nextElementSibling && f.nextElementSibling.matches('table, details, [data-twin], .twin, .text-twin') ? f.nextElementSibling : null);
            out.push({ fig: String(fi), id: f.id || `(figure ${fi})`, ctrls: ids, twin: !!twin });
          });
          return out;
        });
        // Every cell exercises Tab even on pages without an interactive figure.
        await page.keyboard.press('Tab');
        const tab = await page.evaluate(() => document.activeElement?.matches(':focus-visible'));
        report('keyboard', !!tab && (figs.length > 0 || !FIGURE_KINDS.has(kind)),
          `${cell}: Tab reaches visible focus, ${figs.length} figure(s) with controls`);
        if (kind === 'workflow') {
          const loop = figs.find((f) => f.id === 'fig-loop');
          report('keyboard', !!loop, `${cell}: fig-loop ${loop ? `present with ${loop.ctrls.length} control(s)` : 'MISSING (or has no controls)'}`);
        }
        const snapshot = (fi) =>
          page.evaluate((fi) => {
            const f = document.querySelector(`[data-qa-fig="${fi}"]`);
            const live = [...document.querySelectorAll('[aria-live]')].map((e) => e.textContent).join('|');
            return f.outerHTML + '\n' + live + '\n' + document.activeElement?.getAttribute('data-qa-ctl');
          }, fi);
        const radioGroups = new Set();
        for (const f of figs) {
          report('keyboard', f.twin, `${cell} ${f.id}: text twin ${f.twin ? 'present' : 'MISSING'}`);
          for (const c of f.ctrls) {
            const isRadio = c.tag === 'input' && c.type === 'radio';
            if (isRadio && radioGroups.has(c.name)) continue;
            // reach the control from the top of the page with Tab only
            await page.evaluate(() => {
              document.activeElement?.blur();
              scrollTo(0, 0);
            });
            await page.keyboard.press('Tab'); // first stop
            let reached = false;
            for (let i = 0; i < 400; i++) {
              const at = await page.evaluate(() => document.activeElement?.getAttribute('data-qa-ctl') || '');
              if (at === c.id || (isRadio && at && (await page.evaluate((n) => document.activeElement?.name === n, c.name)))) {
                reached = true;
                break;
              }
              await page.keyboard.press('Tab');
            }
            if (!reached) {
              report('keyboard', false, `${cell} ${f.id}: control "${c.label || c.tag}" not reachable with Tab`);
              continue;
            }
            const before = await snapshot(f.fig);
            let keys;
            if (isRadio) {
              radioGroups.add(c.name);
              keys = ['ArrowRight'];
            } else if (c.tag === 'select') keys = ['ArrowDown'];
            else if (c.tag === 'a') keys = ['Enter'];
            else keys = ['Enter'];
            for (const k of keys) await page.keyboard.press(k);
            await settle(page, 350);
            let after = await snapshot(f.fig);
            let how = keys.join('+');
            if (after === before && c.tag !== 'a' && !isRadio) {
              await page.keyboard.press('Space');
              await settle(page, 350);
              after = await snapshot(f.fig);
              how = 'Space';
            }
            // a focus-only control (e.g. a hover/focus highlight) counts as operated when focusing it changed the figure
            const ok = after !== before || (await focusChanges(page, f.fig, c.id));
            report('keyboard', ok, `${cell} ${f.id}: "${c.label || c.tag}"${isRadio ? ' (radio group ' + c.name + ')' : ''} via Tab + ${how}: ${ok ? 'state changed' : 'no change'}`);
          }
        }
      } finally {
        await ctx.close();
      }
    }
  }

  // ---- loop motion (workflow pages, motion enabled) ------------------------------------------
  if (want('loop-motion')) {
    for (const [name, lang, url, kind] of PAGES) {
      if (kind !== 'workflow') continue;
      const labels = LOOP_LABELS[lang];
      const { ctx, page, errors } = await newPage({ colorScheme: 'light', reducedMotion: 'no-preference' });
      try {
        await page.goto(url, { waitUntil: 'load' });
        const setup = await page.evaluate((labels) => {
          const root = document.querySelector('#fig-loop[data-viz-loop], #fig-loop [data-viz-loop]');
          if (!root) return { error: 'no [data-viz-loop] in #fig-loop' };
          const fig = root.closest('#fig-loop');
          const btn = [...fig.querySelectorAll('button')].find((b) => b.innerText.trim() === labels.run);
          if (!btn) return { error: `no button reading "${labels.run}" in #fig-loop` };
          btn.setAttribute('data-qa-run', '');
          return { interval: Number(root.getAttribute('data-interval')), nodes: root.querySelectorAll('[data-loop-node]').length };
        }, labels);
        // a lap is one autoplay run over all stages; a stop check needs >= 2 intervals of lap left after one tick
        const problem =
          setup.error ||
          (!(setup.interval > 0) && 'data-interval on [data-viz-loop] is not a positive number of ms') ||
          (setup.nodes < 4 && `${setup.nodes} [data-loop-node] stage(s): a lap is too short to show that autoplay stops`);
        if (problem) {
          report('loop-motion', false, `${name}: ${problem}`);
          continue;
        }
        const iv = setup.interval;
        // the active stage: which element carries aria-current="step", plus the live caption text
        const state = () =>
          page.evaluate(() => {
            const fig = document.getElementById('fig-loop');
            const cur = fig.querySelector('[aria-current="step"]');
            const live = [...fig.querySelectorAll('[aria-live]')].map((e) => e.textContent.trim()).join('|');
            return `${cur ? [...fig.querySelectorAll('*')].indexOf(cur) : -1}|${live}`;
          });
        const label = () => page.evaluate(() => document.querySelector('[data-qa-run]').innerText.trim());
        const press = async () => {
          await page.focus('[data-qa-run]');
          await page.keyboard.press('Enter');
        };
        // number of stage changes seen within `ms` (returns early once `need` are seen)
        const changes = async (ms, need = Infinity) => {
          let last = await state();
          let n = 0;
          const end = Date.now() + ms;
          while (Date.now() < end && n < need) {
            await page.waitForTimeout(50);
            const s = await state();
            if (s !== last) n++;
            last = s;
          }
          return n;
        };
        const window2 = 2 * iv + 300; // two intervals, plus timer slack
        const stops = async () => {
          await page.waitForTimeout(150);
          return (await changes(2 * iv)) === 0;
        };

        await press();
        const ran = await changes(window2);
        const runLabel = await label();
        const current = await page.evaluate(() => !!document.querySelector('#fig-loop [aria-current="step"]'));
        report(
          'loop-motion',
          ran >= 2 && runLabel === labels.pause && current && errors.length === 0,
          `${name}: Run (Enter) -> ${ran} stage change(s) in ${window2} ms (${setup.nodes} stages, interval ${iv} ms), button reads "${runLabel}", aria-current="step" ${current ? 'set' : 'MISSING'}` +
            (errors.length ? `; page errors: ${errors.slice(0, 3).join(' | ')}` : ''),
        );

        await press();
        const pausedLabel = await label();
        const pauseStops = await stops();
        report('loop-motion', pauseStops && pausedLabel === labels.run, `${name}: Pause -> ${pauseStops ? 'no stage change' : 'stage still CHANGING'} for 2 intervals, button reads "${pausedLabel}"`);

        await press();
        const restarted = (await changes(window2, 1)) >= 1;
        await page.click('[data-motion-toggle]', { timeout: 3000 });
        const globalStops = await stops();
        report('loop-motion', restarted && globalStops, `${name}: Run then global "Pause motion" -> ${restarted ? 'was running' : 'did NOT restart'}; ${globalStops ? 'no stage change' : 'stage still CHANGING'} for 2 intervals`);
        await page.click('[data-motion-toggle]', { timeout: 3000 }); // resume global motion
        await page.waitForTimeout(150);

        // start a fresh lap (Run autoplays one lap, then stops), so the lap cannot end during the check
        if ((await label()) === labels.pause) await press();
        await press();
        const running = (await label()) === labels.pause && (await changes(window2, 1)) >= 1;
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const reduceStops = await stops();
        const anims = await page.evaluate(() => document.getAnimations().length);
        report(
          'loop-motion',
          running && reduceStops && anims === 0,
          `${name}: Run then runtime switch to reduce -> ${running ? 'was running' : 'did NOT restart'}; ${reduceStops ? 'no stage change' : 'stage still CHANGING'} for 2 intervals; getAnimations() ${anims}`,
        );
      } catch (e) {
        report('loop-motion', false, `${name}: ${String(e.message || e).split('\n')[0]}`);
      } finally {
        await ctx.close();
      }
    }
  }

  // ---- fonts ---------------------------------------------------------------------------------
  if (want('fonts')) {
    for (const [name, lang, url] of PAGES) {
      const { ctx, page } = await newPage({});
      const geistReqs = [];
      page.on('request', (r) => {
        if (new URL(r.url()).pathname.endsWith('/Geist-Variable.woff2')) geistReqs.push(r);
      });
      const otf = [];
      page.on('requestfinished', (r) => {
        if (/\.otf$/i.test(new URL(r.url()).pathname)) otf.push(r);
      });
      let firstState = 'unobserved';
      try {
        await page.goto(url, { waitUntil: 'load' });
        await fontsReady(page, lang);
        const info = await page.evaluate(() => {
          const paint = performance.getEntriesByName('first-contentful-paint', 'paint')[0];
          const classes = document.documentElement.classList;
          const active = classes.contains('geist-font');
          const later = classes.contains('geist-later');
          return {
            geist: document.fonts.check('400 16px "Geist Variable"', 'A'),
            korean: document.fonts.check('400 16px SCDream', '\uac00'),
            faces: [...document.fonts].map((f) => ({ family: f.family.replace(/["']/g, ''), weight: String(f.weight), status: f.status })),
            fontState: active === later ? 'invalid markers' : active ? 'geist-font' : 'geist-later',
            // Playwright's request start time is relative to the Unix epoch.
            firstPaint: paint ? performance.timeOrigin + paint.startTime : null,
          };
        });
        firstState = info.fontState;
        const proseFamily = await page.evaluate(proseLeadingFamily);
        const otfCount = otf.length;
        const bytes = (await Promise.all(otf.map((r) => r.sizes()))).reduce((n, x) => n + x.responseBodySize, 0);
        const geist = info.geist && info.faces.some((f) => f.family === 'Geist Variable' && f.status === 'loaded');
        const starts = geistReqs.map((r) => r.timing().startTime);
        const afterPaint = Number.isFinite(info.firstPaint) && starts.length > 0 &&
          starts.every((start) => Number.isFinite(start) && start > 0 && start >= info.firstPaint);
        const expectedFamily = firstState === 'geist-font' ? 'Geist Variable' : firstState === 'geist-later' ? 'Geist Fallback' : null;
        const sc = info.faces.filter((f) => /SCDream|S-Core Dream/i.test(f.family));
        const ok = lang === 'ko' ? info.korean && sc.some((f) => f.family === 'SCDream' && f.weight === '400' && f.status === 'loaded') && bytes > 0
          : sc.length === 0 && otfCount === 0;
        const offsets = starts.map((start) => info.firstPaint !== null && Number.isFinite(start) && start > 0
          ? `${(start - info.firstPaint).toFixed(1)} ms` : 'unavailable');
        await reloadWithGeist(page, lang);
        report('fonts', geist && afterPaint && proseFamily === expectedFamily && ok,
          `${name}: first visit ${firstState}; Geist loaded ${geist}; Geist request starts relative to first contentful paint: ${offsets.join(', ') || 'none'} (pass ${afterPaint}); ` +
          `prose font-family: ${proseFamily || 'no paragraph'}; SCDream loaded ${sc.some((f) => f.status === 'loaded')}; ${otfCount} OTF requests, ${bytes} B body; ` +
          'returning visit: Geist active at DOMContentLoaded and first in the prose font stack');
      } catch (error) {
        report('fonts', false, `${name}: first visit ${firstState}; ${error.message.split('\n')[0]}`);
      } finally {
        await ctx.close();
      }
    }
  }
  // ---- fragment clearance under the sticky block (overview, 1440 px) --------------------------
  if (want('clearance')) {
    for (const [name, lang, url, kind] of PAGES) {
      if (kind !== 'overview') continue;
      const tag = `${name}#gates 1440`;
      const { ctx, page } = await newPage({ viewport: { width: 1440, height: 844 }, colorScheme: 'light', reducedMotion: 'reduce' });
      try {
        await visitWithGeist(page, url + '#gates', lang);
        await settle(page);
        const c = await page.evaluate(stickyClearance, '#gates h2');
        const ok = !c.error && c.stuck.topbar && c.stuck.sub && c.scrollY > 0 && c.top >= c.bottom - 0.5;
        report(
          'clearance',
          ok,
          `${tag}: ${c.error || `top bar sticky ${c.stuck.topbar}, sub-bar sticky ${c.stuck.sub}; scrollY ${c.scrollY}; heading top ${c.top} px, sticky block bottom ${c.bottom} px`}`,
        );
      } catch (e) {
        report('clearance', false, `${tag}: ${String(e.message || e).split('\n')[0]}`);
      } finally {
        await ctx.close();
      }
    }
  }

  // ---- edition links on the project pages ------------------------------------------------------
  if (want('editions')) {
    for (const [name, lang, url, kind] of PAGES) {
      if (kind !== 'project') continue;
      for (const width of WIDTHS) {
        for (const ed of ['overview', 'doc']) {
          const target = new URL(LINKS.project[ed], url).href;
          const tag = `${name} ${width}: edition link to ${new URL(target).pathname}`;
          const { ctx, page } = await newPage({ viewport: { width, height: 844 }, colorScheme: 'light', reducedMotion: 'reduce' });
          try {
            await page.goto(url, { waitUntil: 'load' });
            const marked = await page.evaluate((target) => {
              const a = [...document.querySelectorAll('nav.sn-eds a')].find((x) => {
                const r = x.getBoundingClientRect();
                return x.href === target && x.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0 && r.height > 0;
              });
              if (a) a.setAttribute('data-qa-ed', '');
              return !!a;
            }, target);
            if (!marked) {
              report('editions', false, `${tag}: no displayed nav.sn-eds link`);
              continue;
            }
            await page.focus('[data-qa-ed]');
            await Promise.all([page.waitForURL((u) => u.href !== url, { waitUntil: 'load', timeout: 10000 }), page.keyboard.press('Enter')]);
            const got = await page.evaluate(() => ({ href: location.href, lang: document.documentElement.lang }));
            report('editions', got.href === target && got.lang === lang, `${tag} (Enter) lands on ${new URL(got.href).pathname}, lang ${got.lang} (want ${new URL(target).pathname}, ${lang})`);
          } catch (e) {
            report('editions', false, `${tag}: ${String(e.message || e).split('\n')[0]}`);
          } finally {
            await ctx.close();
          }
        }
      }
    }
  }

  // ---- redirect pages and old overview fragments --------------------------------------------
  const REDIRECT_CASES = [
    ['workflow/', 'cc-orch/workflow/'],
    ['guide/', 'cc-orch/guide/'],
    ['ko/workflow/', 'ko/cc-orch/workflow/'],
    ['ko/guide/', 'ko/cc-orch/guide/'],
    ['workflow/?lang=en#tips', 'cc-orch/workflow/?lang=en#tips'],
  ];
  const FRAGMENT_CASES = [
    ['#how', 'cc-orch/#how'],
    ['#how-title', 'cc-orch/#how-title'],
    ['ko/#faq', 'ko/cc-orch/#faq'],
    ['#compare', '#compare'],
    ['#main', '#main'],
  ];
  if (want('redirects') || want('fragments')) {
    const cases = [...(want('redirects') ? REDIRECT_CASES.map((c) => ['redirects', ...c]) : []), ...(want('fragments') ? FRAGMENT_CASES.map((c) => ['fragments', ...c]) : [])];
    for (const [check, from, to] of cases) {
      const { ctx, page } = await newPage({ colorScheme: 'light', reducedMotion: 'reduce' });
      try {
        const got = await land(page, from, to);
        report(check, got === '/' + to, `/${from} ends on ${got} (want /${to})`);
      } catch (e) {
        report(check, false, `/${from}: ${String(e.message || e).split('\n')[0]}`);
      } finally {
        await ctx.close();
      }
    }
  }
  if (want('fragments')) {
    for (const width of WIDTHS) {
      const tag = `/cc-doc/#tbl-editions ${width}`;
      const { ctx, page } = await newPage({ viewport: { width, height: 844 }, colorScheme: 'light', reducedMotion: 'reduce' });
      try {
        await visitWithGeist(page, server.url + 'cc-doc/#tbl-editions', 'en');
        await settle(page);
        const c = await page.evaluate(stickyClearance, '#tbl-editions');
        const ok = !c.error && c.stuck.topbar && c.shown && c.top >= c.bottom - 0.5 && c.top < c.innerHeight;
        report(
          'fragments',
          ok,
          `${tag}: ${c.error || `element displayed ${c.shown}, top ${c.top} px (sticky block bottom ${c.bottom} px, viewport ${c.innerHeight} px)`}`,
        );
      } catch (e) {
        report('fragments', false, `${tag}: ${String(e.message || e).split('\n')[0]}`);
      } finally {
        await ctx.close();
      }
    }
  }

  if (want('fragments')) {
    // the open project page: a hash set in the same tab (no reload) is forwarded too, unless the page owns it
    for (const [base, cases] of [
      ['', [['#how', 'cc-orch/#how'], ['#compare', '#compare']]],
      ['ko/', [['#how', 'ko/cc-orch/#how'], ['#compare', 'ko/#compare']]],
    ]) {
      for (const [hash, to] of cases) {
        const tag = `/${base} then location.hash = '${hash}' (same tab)`;
        const { ctx, page } = await newPage({ colorScheme: 'light', reducedMotion: 'reduce' });
        try {
          await page.goto(server.url + base, { waitUntil: 'load' });
          await settle(page, 300);
          await page.evaluate((h) => {
            location.hash = h;
          }, hash);
          const want = '/' + to;
          const at = () => {
            const u = new URL(page.url());
            return u.pathname + u.search + u.hash;
          };
          try {
            await page.waitForURL(() => at() === want, { waitUntil: 'load', timeout: 10000 });
          } catch {
            // reported from the end URL
          }
          await settle(page, 1000);
          report('fragments', at() === want, `${tag} ends on ${at()} (want ${want})`);
        } catch (e) {
          report('fragments', false, `${tag}: ${String(e.message || e).split('\n')[0]}`);
        } finally {
          await ctx.close();
        }
      }
    }
  }

  // ---- focus ring not clipped (cc-orch tabs at 390 px; edition links at 390 and 1440 px) ---------
  if (want('focus-ring')) {
    for (const [name, lang, url, kind] of PAGES) {
      for (const theme of THEMES) for (const width of WIDTHS) {
        const sels = [...(ORCH_KINDS.has(kind) ? ['nav.sn-pages a'] : []), 'nav.sn-eds a'];
        const { ctx, page } = await newPage({ viewport: { width, height: 844 }, colorScheme: theme, reducedMotion: 'reduce' });
        try {
          await visitWithGeist(page, url, lang);
          const targets = await page.evaluate((sels) => {
            const shown = (a) => {
              const r = a.getBoundingClientRect();
              return a.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0 && r.height > 0;
            };
            const out = [];
            for (const sel of sels) {
              [...document.querySelectorAll(sel)].filter(shown).forEach((a, i) => {
                a.setAttribute('data-qa-ring', `${sel}#${i}`);
                out.push({ id: `${sel}#${i}`, sel, label: a.textContent.trim().slice(0, 24) });
              });
            }
            return out;
          }, sels);
          for (const sel of sels) if (!targets.some((t) => t.sel === sel)) report('focus-ring', false, `${name} ${theme}/${width}: no displayed ${sel}`);
          for (const t of targets) {
            const tag = `${name} ${theme}/${width}: ${t.sel} "${t.label}"`;
            // reach the link with Tab from the top of the page (keyboard focus, so :focus-visible applies)
            await page.evaluate(() => {
              document.activeElement?.blur();
              scrollTo(0, 0);
            });
            let reached = false;
            for (let i = 0; i < 80 && !reached; i++) {
              await page.keyboard.press('Tab');
              reached = await page.evaluate((id) => document.activeElement?.getAttribute('data-qa-ring') === id, t.id);
            }
            if (!reached) {
              report('focus-ring', false, `${tag}: not reached with Tab`);
              continue;
            }
            const r = await page.evaluate(() => {
              const a = document.activeElement;
              const cs = getComputedStyle(a);
              const width = parseFloat(cs.outlineWidth) || 0;
              const grow = (parseFloat(cs.outlineOffset) || 0) + width;
              const b = a.getBoundingClientRect();
              const ring = { l: b.left - grow, t: b.top - grow, r: b.right + grow, b: b.bottom + grow };
              const stop = a.closest('.sn-sub, header[data-pk="site-header"]');
              const clips = [];
              for (let e = a.parentElement; e; e = e === stop ? null : e.parentElement) {
                const s = getComputedStyle(e);
                if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
                const eb = e.getBoundingClientRect();
                const pad = { l: eb.left + e.clientLeft, t: eb.top + e.clientTop };
                pad.r = pad.l + e.clientWidth;
                pad.b = pad.t + e.clientHeight;
                const inside = ring.l >= pad.l - 0.5 && ring.t >= pad.t - 0.5 && ring.r <= pad.r + 0.5 && ring.b <= pad.b + 0.5;
                const where = `${e.tagName.toLowerCase()}${e.className ? '.' + String(e.className).trim().split(/\s+/).join('.') : ''}`;
                clips.push({ where, inside, overflow: `${s.overflowX}/${s.overflowY}`, pad: [pad.l, pad.t, pad.r, pad.b].map((x) => Math.round(x * 10) / 10) });
              }
              // paint order: at points on the middle of the outline stroke, what document.elementsFromPoint lists above the
              // link and its ancestors; a hit inside a sticky or fixed box that is not an ancestor of the link covers the ring
              const fixedOf = (e) => {
                for (; e && e !== document.documentElement; e = e.parentElement) if (/^(sticky|fixed)$/.test(getComputedStyle(e).position)) return e;
                return null;
              };
              const mid = width / 2;
              const pts = [];
              for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) {
                const x = ring.l + (ring.r - ring.l) * f;
                const y = ring.t + (ring.b - ring.t) * f;
                pts.push([x, ring.t + mid], [x, ring.b - mid], [ring.l + mid, y], [ring.r - mid, y]);
              }
              const covers = new Set(); let sampled = 0;
              for (const [x, y] of pts) {
                if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue; else sampled++;
                for (const e of document.elementsFromPoint(x, y)) {
                  if (e === a || e.contains(a) || a.contains(e)) break;
                  const f = fixedOf(e);
                  if (f && !f.contains(a)) {
                    covers.add(`${f.tagName.toLowerCase()}${f.className ? '.' + String(f.className).trim().split(/\s+/).join('.') : ''}`);
                    break;
                  }
                }
              }
              return {
                focusVisible: a.matches(':focus-visible'),
                style: cs.outlineStyle,
                covered: [...covers], sampled,
                width,
                grow,
                ring: [ring.l, ring.t, ring.r, ring.b].map((x) => Math.round(x * 10) / 10),
                stop: !!stop,
                clips,
              };
            });
            const bad = r.clips.filter((c) => !c.inside);
            // the ring may sit inside the link (negative offset); it must exist and nothing may clip it
            const ok = r.focusVisible && r.style !== 'none' && r.width > 0 && r.stop && !bad.length && !r.covered.length && r.sampled > 0;
            report(
              'focus-ring',
              ok,
              `${tag}: :focus-visible ${r.focusVisible}, outline ${r.style} ${r.width} px (offset + width ${r.grow} px), ring box [${r.ring.join(', ')}]; ` +
                (r.clips.length ? r.clips.map((c) => `${c.where} (${c.overflow}) padding box [${c.pad.join(', ')}] ${c.inside ? 'contains it' : 'CLIPS it'}`).join('; ') : 'no clipping ancestor') +
                (r.covered.length ? `; COVERED by ${r.covered.join(', ')} (sticky/fixed, paints above it)` : '; no sticky or fixed box over it') + `; ${r.sampled} point(s) sampled` +
                (r.stop ? '' : '; not inside .sn-sub or header[data-pk="site-header"]'),
            );
          }
        } catch (e) {
          report('focus-ring', false, `${name} ${theme}/${width}: ${String(e.message || e).split('\n')[0]}`);
        } finally {
          await ctx.close();
        }
      }
    }
  }

  // ---- saved language ------------------------------------------------------------------------
  if (want('saved-lang')) {
    const { ctx, page } = await newPage({ colorScheme: 'light', reducedMotion: 'reduce' });
    // save Korean the way a visitor does: the EN project page's language link (keyboard)
    const saveKo = async () => {
      await page.goto(server.url + '?lang=en', { waitUntil: 'load' });
      await page.focus('a[data-pk="lang-link"][hreflang="ko"]');
      await Promise.all([page.waitForURL((u) => new URL(u).pathname === '/ko/', { waitUntil: 'load', timeout: 10000 }), page.keyboard.press('Enter')]);
      return page.evaluate(() => {
        try {
          return localStorage.getItem('ppk-lang');
        } catch {
          return null;
        }
      });
    };
    const cases = [
      ...Object.values(ROUTES).map((r) => [r, 'ko/' + r]),
      ['#how', 'ko/cc-orch/#how'],
      ...Object.values(ROUTES).map((r) => [r + '?lang=en', r + '?lang=en']),
    ];
    try {
      for (const [from, to] of cases) {
        try {
          const saved = await saveKo();
          if (saved !== 'ko') {
            report('saved-lang', false, `/${from}: saving Korean through the language link left ppk-lang=${saved}`);
            continue;
          }
          const got = await land(page, from, to);
          const lang = await page.evaluate(() => document.documentElement.lang);
          const wantLang = to.startsWith('ko/') ? 'ko' : 'en';
          report('saved-lang', got === '/' + to && lang === wantLang, `Korean saved: /${from} ends on ${got}, lang ${lang} (want /${to}, ${wantLang})`);
        } catch (e) {
          report('saved-lang', false, `/${from}: ${String(e.message || e).split('\n')[0]}`);
        }
      }
      const differential = [
        ['workflow/?x=1#loop', 'ko/cc-orch/workflow/#loop'],
        ['workflow/?x=1&lang=en#loop', 'cc-orch/workflow/?x=1&lang=en#loop'],
        ['#how', 'ko/cc-orch/#how'],
      ];
      for (const [from, to] of differential) {
        const paths = [];
        for (const current of [baselineServer, server]) {
          const sub = await newPage({ reducedMotion: 'reduce' }, new URL(current.url).origin);
          try {
            await sub.ctx.addInitScript(() => localStorage.setItem('ppk-lang', 'ko'));
            paths.push(await land(sub.page, from, to, current));
          } finally {
            await sub.ctx.close();
          }
        }
        report('saved-lang', paths[0] === paths[1] && paths[1] === '/' + to,
          `/${from}: baseline ${paths[0]}, current ${paths[1]}, expected /${to}`);
      }
      await page.goto(server.url + 'cc-orch/workflow/?lang=en#loop', { waitUntil: 'load' });
      for (const [dest, lang] of [['ko/cc-orch/workflow/#loop', 'ko'], ['cc-orch/workflow/?lang=en#loop', 'en']]) {
        await Promise.all([
          page.waitForURL(server.url + dest, { waitUntil: 'load', timeout: 10000 }),
          page.locator('a[data-pk="lang-link"]').press('Enter', { timeout: 5000 }),
        ]);
        const actual = await page.evaluate(() => [document.documentElement.lang, localStorage.getItem('ppk-lang')]);
        report('saved-lang', actual.every((value) => value === lang), `language link keeps #loop at /${dest}; saved ${actual[1]}`);
      }
    } catch (error) {
      report('saved-lang', false, error.message.split('\n')[0]);
    } finally {
      await ctx.close();
    }
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  if (baselineServer) await baselineServer.close();
  if (baselineScratch) fs.rmSync(baselineScratch, { recursive: true, force: true });
  await server.close();
}

if (want('requests') || SHOTS) {
  report('requests', foreign.size === 0, `${requestCount} request(s) observed, ${foreign.size} to another origin${foreign.size ? ': ' + [...foreign].slice(0, 5).join(', ') : ''}`);
}

// open /<from> below the server root and wait until the URL is /<to> (redirects run by script); then wait for any later
// redirect and return the final path + query + hash
async function land(page, from, to, origin = server) {
  const want = '/' + to;
  const at = () => {
    const u = new URL(page.url());
    return u.pathname + u.search + u.hash;
  };
  try {
    await page.goto(origin.url + from, { waitUntil: 'load' });
  } catch (e) {
    if (!/interrupted|ERR_ABORTED/.test(String(e.message || e))) throw e;
  }
  try {
    await page.waitForURL(() => at() === want, { waitUntil: 'load', timeout: 10000 });
  } catch {
    // reported by the caller from the final URL
  }
  await settle(page, 1000);
  return at();
}

// in the page: the bottom of the sticky block (the sticky or fixed self-or-ancestors of header[data-pk="site-header"] and .sn-sub) and the
// top of the element `sel`
function stickyClearance(sel) {
  const stickyOf = (q) => {
    for (let e = document.querySelector(q); e && e !== document.documentElement; e = e.parentElement) {
      const p = getComputedStyle(e).position;
      if (p === 'sticky' || p === 'fixed') return e;
    }
    return null;
  };
  const el = document.querySelector(sel);
  if (!el) return { error: `no ${sel}` };
  if (!document.querySelector('header[data-pk="site-header"]')) return { error: 'no header[data-pk="site-header"]' };
  const s = { topbar: stickyOf('header[data-pk="site-header"]'), sub: document.querySelector('.sn-sub') ? stickyOf('.sn-sub') : null };
  const blocks = [s.topbar, s.sub].filter(Boolean);
  const r = el.getBoundingClientRect();
  const round = (x) => Math.round(x * 10) / 10;
  return {
    stuck: { topbar: !!s.topbar, sub: !!s.sub },
    bottom: blocks.length ? round(Math.max(...blocks.map((b) => b.getBoundingClientRect().bottom))) : 0,
    top: round(r.top),
    shown: el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0 && r.height > 0,
    scrollY: Math.round(scrollY),
    innerHeight,
  };
}

async function focusChanges(page, fi, id) {
  return page.evaluate(
    ([fi, id]) => {
      const f = document.querySelector(`[data-qa-fig="${fi}"]`);
      const c = f.querySelector(`[data-qa-ctl="${id}"]`);
      c.blur();
      const a = f.outerHTML;
      c.focus();
      const b = f.outerHTML;
      return a !== b;
    },
    [fi, id],
  );
}

async function fontsReady(page, lang) {
  await page.waitForFunction((language) => {
    const classes = document.documentElement.classList;
    return (classes.contains('geist-font') || classes.contains('geist-later')) &&
      (language !== 'ko' || classes.contains('ko-font'));
  }, lang, { timeout: 8000 });
  await page.evaluate(() => document.fonts.ready);
}

function proseLeadingFamily() {
  const prose = document.querySelector('p.lede') || document.querySelector('main p');
  return prose ? getComputedStyle(prose).fontFamily.split(',')[0].trim().replace(/["']/g, '') : '';
}

async function reloadWithGeist(page, lang) {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      window.qaGeistAtDomContentLoaded = document.documentElement.classList.contains('geist-font');
    }, { once: true });
  });
  const url = page.url();
  // Reload always creates a new document, even when the test URL has a fragment.
  const response = await page.reload({ waitUntil: 'load' });
  assert.equal(page.url(), url, 'Returning visit changed the URL');
  assert.equal(await page.evaluate(() => window.qaGeistAtDomContentLoaded), true, 'Returning visit lacked geist-font at DOMContentLoaded');
  await fontsReady(page, lang);
  assert.equal(await page.evaluate(proseLeadingFamily), 'Geist Variable', 'Returning prose does not lead with Geist Variable');
  return response;
}

async function visitWithGeist(page, url, lang) {
  await page.goto(url, { waitUntil: 'load' });
  await fontsReady(page, lang);
  return reloadWithGeist(page, lang);
}

// Collect CSS colors in the browser's sRGB canvas space, then composite the text and
// its background independently through the element's ancestor backgrounds.
function renderedContrast() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colors = new Map();
  const color = (value) => {
    if (!CSS.supports('color', value)) throw new Error(`unsupported paint ${value}`);
    if (!colors.has(value)) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      colors.set(value, Array.from(ctx.getImageData(0, 0, 1, 1).data, (n) => n / 255));
    }
    return colors.get(value);
  };
  const over = (front, back) => {
    const covered = back[3] * (1 - front[3]);
    const alpha = front[3] + covered;
    if (!alpha) return [0, 0, 0, 0];
    return [...front.slice(0, 3).map((n, i) => (n * front[3] + back[i] * covered) / alpha), alpha];
  };
  const luminance = (rgb) => rgb.slice(0, 3).reduce((sum, n, i) =>
    sum + [0.2126, 0.7152, 0.0722][i] * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4), 0);
  const failures = [];
  let checked = 0;
  for (const el of document.querySelectorAll('body, body *')) {
    if (el.closest('script, style, template, noscript, [hidden], .sr-only:not(:focus), .vh:not(:focus)')) continue;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const texts = [...el.childNodes].filter((n) => {
      if (n.nodeType !== Node.TEXT_NODE || !n.textContent.trim()) return false;
      const range = document.createRange();
      range.selectNodeContents(n);
      return [...range.getClientRects()].some((r) => r.width > 0 && r.height > 0);
    });
    if (!texts.length) continue;
    const style = getComputedStyle(el);
    const isSvg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    const size = parseFloat(style.fontSize);
    const minimum = size >= 24 || size >= 18.66 && Number(style.fontWeight) >= 700 ? 3 : 4.5;
    const label = `${el.id ? '#' + el.id : el.localName} "${texts.map((n) => n.textContent.trim()).join(' ').slice(0, 55)}"`;
    checked++;
    try {
      let fg = [...color(isSvg ? style.fill : style.webkitTextFillColor || style.color)];
      if (isSvg) fg[3] *= Number(style.fillOpacity);
      let bg = [0, 0, 0, 0];
      for (let ancestor = el; ancestor; ancestor = ancestor.parentElement) {
        const paint = getComputedStyle(ancestor);
        if (paint.backgroundImage !== 'none' && bg[3] < 1) throw new Error('background image under text');
        const underneath = color(paint.backgroundColor);
        fg = over(fg, underneath);
        bg = over(bg, underneath);
        fg[3] *= Number(paint.opacity);
        bg[3] *= Number(paint.opacity);
      }
      if (bg[3] !== 1) throw new Error('missing opaque backdrop');
      const a = luminance(fg), b = luminance(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < minimum) failures.push(`${label} ${ratio.toFixed(2)}:1 < ${minimum}:1`);
    } catch (error) {
      failures.push(`${label} ${error.message}`);
    }
  }
  return { checked, failures };
}

async function captureShots() {
  fs.mkdirSync(path.dirname(SHOTS), { recursive: true });
  fs.mkdirSync(SHOTS);
  const shots = [];
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
    assert.match(commit, /^[0-9a-f]{40}$/);
    for (const [route, lang, url, kind] of PAGES) for (const theme of THEMES) for (const width of WIDTHS) {
      const { ctx, page, errors } = await newPage({ viewport: { width, height: 844 }, colorScheme: theme, reducedMotion: 'reduce' });
      try {
        const response = await visitWithGeist(page, url, lang);
        assert.equal(response?.status(), 200, route);
        assert.equal(page.url(), url, route);
        assert.deepEqual(errors, [], route);
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
        const file = `${kind}-${lang}-${theme}-${width}.png`;
        const screenshot = path.join(SHOTS, file);
        await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
        const png = fs.readFileSync(screenshot);
        assert.ok(png.length > 33 && png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), file + ': invalid PNG');
        const actualWidth = png.readUInt32BE(16), height = png.readUInt32BE(20);
        assert.equal(actualWidth, width, file + ': incorrect width');
        assert.ok(height >= 844, file + ': incorrect height');
        shots.push({ file, url, width, height, theme, sha256: createHash('sha256').update(png).digest('hex') });
      } finally {
        await ctx.close();
      }
    }
    assert.equal(shots.length, 40);
    assert.equal(foreign.size, 0, 'external request during screenshots');
    const fontState = 'returning visit (Geist from first paint)';
    fs.writeFileSync(path.join(SHOTS, 'shots.json'), JSON.stringify({ commit, fontState, shots }, null, 2) + '\n', { flag: 'wx' });
    report('shots', true, `${shots.length} PNGs and shots.json in ${SHOTS}`);
  } catch (error) {
    fs.rmSync(SHOTS, { recursive: true, force: true });
    throw error;
  }
}

async function checkPrefix() {
  const prefix = '/cc-orchestra-site/';
  const prefixed = await startServer(DIST, { prefix });
  const origin = new URL(prefixed.url).origin;
  try {
    const redirects = ['workflow/', 'guide/', 'ko/workflow/', 'ko/guide/'];
    const routes = [...PAGES.map(([name, lang, , kind]) => [name.slice(1), lang, kind]),
      ...redirects.map((route) => [route, route.startsWith('ko/') ? 'ko' : 'en', 'redirect'])];
    for (const [route, lang, kind] of routes) {
      const { ctx, page, errors } = await newPage({ reducedMotion: 'reduce' }, origin);
      const bad = [];
      page.on('request', (req) => {
        const u = new URL(req.url());
        if (u.origin !== origin || !u.pathname.startsWith(prefix)) bad.push('outside prefix: ' + u.href);
      });
      page.on('requestfailed', (req) => bad.push(`failed: ${req.url()} (${req.failure()?.errorText})`));
      page.on('response', (response) => {
        if (!response.ok() && (response.status() < 300 || response.status() >= 400)) bad.push(`HTTP ${response.status()}: ${response.url()}`);
      });
      try {
        const url = prefixed.url + route;
        const target = kind === 'redirect' ? prefixed.url + (lang === 'ko' ? 'ko/' : '') + 'cc-orch/' + route.replace(/^ko\//, '') : url;
        await page.goto(url, { waitUntil: 'load' }).catch((error) => {
          if (kind !== 'redirect' || !/interrupted|ERR_ABORTED/.test(error.message)) throw error;
        });
        await page.waitForURL(target, { waitUntil: 'networkidle', timeout: 10000 });
        const links = await page.locator('a[href]').evaluateAll((anchors) => anchors.map((a) => a.href));
        for (const href of links) {
          const u = new URL(href);
          if (u.origin === origin && !u.pathname.startsWith(prefix)) bad.push('link outside prefix: ' + href);
        }
        if (kind !== 'redirect') {
          const pair = lang === 'en' ? 'ko/' + route : route.slice(3) + '?lang=en';
          const links = [
            ['a[data-pk="lang-link"]', [pair]],
            ['header nav.sn-eds a', [LINKS[kind].overview, LINKS[kind].doc]],
            ...(ORCH_KINDS.has(kind) ? [['nav.sn-pages a', [LINKS[kind].overview, LINKS[kind].workflow, LINKS[kind].guide]]] : []),
          ];
          for (const [selector, hrefs] of links) {
            for (const [i, href] of hrefs.entries()) {
              await page.evaluate(() => localStorage.removeItem('ppk-lang'));
              await page.goto(url, { waitUntil: 'load' });
              const dest = new URL(href, selector.startsWith('a[') ? prefixed.url : url);
              await Promise.all([
                page.waitForURL(dest.href, { waitUntil: 'networkidle', timeout: 10000 }),
                page.locator(selector).nth(i).press('Enter', { timeout: 5000 }),
              ]);
            }
          }
        }
        report('prefix', bad.length === 0 && errors.length === 0,
          `/${route}: stays under ${prefix}; ${[...bad, ...errors].join('; ') || 'all requests and navigation passed'}`);
      } catch (error) {
        report('prefix', false, `/${route}: ${error.message.split('\n')[0]}; ${bad.join('; ')}`);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await prefixed.close();
  }
}

async function figureTrace(page, url, kind, approvedText) {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await page.goto(url, { waitUntil: 'load' });
  const trace = [];
  const arch = kind === 'overview';
  const root = arch ? '[data-viz-a]' : '[data-viz-loop]';
  const node = arch ? '[data-node]' : '[data-loop-node]';
  const run = arch ? '[data-run]' : '[data-loop-run]';
  const step = arch ? 'button[data-step]' : '[data-loop-step]';
  const reset = arch ? '[data-reset]' : '[data-loop-reset]';
  const interval = Number(await page.locator(root).getAttribute('data-interval'));
  const stages = await page.locator(`${root} ${node}`).count();
  assert.ok(interval >= 500 && interval <= 5000 && stages > 1 && stages <= 20, 'figure timing inputs');
  const click = (selector, index = 0) => page.locator(selector).nth(index).evaluate((el) => el.click(), undefined, { timeout: 5000 });
  const active = () => page.locator(root).getAttribute('data-step');
  const state = () => page.evaluate(({ arch, approvedText }) => {
    const selectors = arch
      ? ['[data-viz-a]', '[data-node]', '[data-gate]', '[data-gate-state]', '[data-run]', '[data-run-label]', '[data-caption]',
        '[data-lead-text]', '[data-risk]', '[data-row]', '[data-risk-row]', '.vc-cell', '.vc-state', '.vb-item', '.vb-link']
      : ['[data-viz-loop]', '[data-loop-node]', '[data-loop-run]', '[data-loop-run-label]', '[data-loop-caption]', '[data-loop-num]'];
    const textNodes = '[data-caption], [data-gate-state], [data-run-label], [data-lead-text], .vc-state, [data-loop-run-label], [data-loop-caption], [data-loop-num]';
    return [...document.querySelectorAll(selectors.join(', '))].map((el) => {
      let text = el.matches(textNodes) ? el.textContent.replace(/\s+/g, ' ').trim() : '';
      if (Object.hasOwn(approvedText, text)) text = approvedText[text];
      return [el.localName, el.getAttribute('aria-pressed'), el.getAttribute('aria-current'), el.getAttribute('data-step'),
        [...el.classList].filter((c) => c.startsWith('is-') && c !== 'is-in').sort(), text];
    });
  }, { arch, approvedText });
  const record = async (label) => trace.push([label, await state()]);
  const action = async (label, selector, index) => {
    await click(selector, index);
    await record(label);
  };
  const tick = async (label, duration = interval) => {
    await page.clock.runFor(duration);
    await record(label);
  };
  await record('initial');
  if (arch) {
    const risks = await page.locator('[data-viz-a] button[data-risk]').all();
    assert.equal(risks.length, 4);
    for (const [i, risk] of risks.entries()) {
      const id = await risk.getAttribute('data-risk');
      await action(`risk ${id}`, '[data-viz-a] button[data-risk]', i);
      assert.equal(await risk.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.vc-row.is-sel').getAttribute('data-row'), id);
      await action(`${id} reset`, reset);
      await action(`${id} run`, run);
      for (let j = 1; j <= stages; j++) await tick(`${id} timer ${j}`);
      assert.equal(await active(), String(stages + 1));
      await action(`${id} reset before step`, reset);
      for (let j = 1; j <= stages + 1; j++) await action(`${id} step ${j}`, step);
    }
    const matrix = page.locator('[data-viz-c] button[data-risk]');
    assert.equal(await matrix.count(), 4);
    await matrix.first().focus();
    for (let i = 0; i < 4; i++) {
      assert.ok(await matrix.nth(i).evaluate((el) => el === document.activeElement));
      await page.keyboard.press(i % 2 ? 'Space' : 'Enter');
      await record(`gate matrix keyboard ${i + 1}`);
      assert.equal(await matrix.nth(i).getAttribute('aria-pressed'), 'true');
      if (i < 3) await page.keyboard.press('Tab');
    }
    const roles = page.locator('#fig-providers .vb-item');
    assert.equal(await roles.count(), 8);
    for (let i = 0; i < 8; i++) {
      await roles.nth(i).focus();
      await record(`provider focus ${i + 1}`);
      assert.equal(await page.locator('#fig-providers .vb-link.is-hl').count(), 1);
      await action(`provider pin ${i + 1}`, '#fig-providers .vb-item', i);
      assert.equal(await roles.nth(i).getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Escape');
      await record(`provider Escape ${i + 1}`);
      assert.equal(await page.locator('#fig-providers .vb-link.is-hl').count(), 0);
    }
  } else {
    await action('loop run', run);
    await tick('loop timer');
    assert.equal(await active(), '3');
    await action('loop pause', run);
    const paused = await active();
    await tick('loop paused through three intervals', interval * 3);
    assert.equal(await active(), paused);
    await action('loop step', step);
    assert.equal(await active(), String(Number(paused) + 1));
    await action('loop reset', reset);
    assert.equal(await active(), '1');
  }
  await action('reset before motion switch', reset);
  await action('run before motion switch', run);
  assert.match(await page.locator(run).getAttribute('class'), /\bis-running\b/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction((s) => !document.querySelector(s).classList.contains('is-running'), run, { polling: 50, timeout: 3000 });
  await record('reduced motion enabled');
  const stopped = await active();
  await tick('reduced motion after three intervals', interval * 3);
  assert.equal(await active(), stopped);
  await action('reduced-motion run advances once', run);
  assert.equal(await active(), String(Number(stopped) + 1));
  const once = await active();
  await tick('reduced-motion after run', interval * 3);
  assert.equal(await active(), once);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  return trace;
}

async function checkFigures() {
  const entries = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/content-diff-expected.json'), 'utf8'));
  for (const [name, , url, kind] of PAGES) {
    if (!FIGURE_KINDS.has(kind)) continue;
    const approved = Object.fromEntries(entries.filter((entry) =>
      '/' + entry.route === name && entry.record.endsWith('/controller text') && entry.reason === 'korean-writing C-11',
    ).flatMap(({ before, after }) => before.map(([attribute, old], i) => {
      assert.equal(attribute, after[i][0]);
      return [old, after[i][1]];
    })));
    const traces = [];
    try {
      for (const from of [baselineServer.url + name.slice(1), url]) {
        const { ctx, page } = await newPage({ reducedMotion: 'no-preference' }, new URL(from).origin);
        try {
          traces.push(await figureTrace(page, from, kind, from === url ? {} : approved));
        } finally {
          await ctx.close();
        }
      }
      assert.equal(traces[0].length, traces[1].length);
      for (const [i, [label, old]] of traces[0].entries()) {
        const [currentLabel, current] = traces[1][i];
        assert.equal(label, currentLabel);
        assert.deepEqual(current, old, `figure state differs after ${label}`);
      }
      report('figures', true, `${name}: matched ${traces[0].length} baseline states, including runtime reduced motion`);
    } catch (error) {
      report('figures', false, `${name}: ${error.message.split('\n')[0]}`);
    }
    for (const width of WIDTHS) {
      const { ctx, page } = await newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
      try {
        await page.goto(url, { waitUntil: 'load' });
        const failures = await page.evaluate((kind) => {
          const ids = kind === 'overview' ? ['fig-arch', 'fig-gates', 'fig-providers'] : ['fig-loop'];
          const issues = [];
          for (const id of ids) {
            const figure = document.getElementById(id);
            if (!figure) { issues.push(id + ': missing figure'); continue; }
            if (id === 'fig-providers') {
              const lists = [...figure.querySelectorAll('ul.vb-list, ol.vb-list, [role="list"].vb-list')];
              if (lists.length !== 2 || lists.some((list) => {
                const items = [...list.querySelectorAll('button')];
                return !list.checkVisibility() || items.length !== 4 || items.some((item) =>
                  !item.checkVisibility() || !item.textContent.trim() || item.getBoundingClientRect().width <= 0);
              })) issues.push(id + ': missing or unreadable role lists');
            } else {
              const selector = `[data-twin], [data-twin-for="${id}"]`;
              const twin = figure.querySelector(selector) ||
                (figure.nextElementSibling?.matches(selector) ? figure.nextElementSibling : null);
              if (!twin?.textContent.trim() || !twin.checkVisibility()) issues.push(id + ': missing visible text twin');
            }
          }
          return issues;
        }, kind);
        report('figures', failures.length === 0, `${name} ${width}: ${failures.join('; ') || 'text equivalents present'}`);
      } finally {
        await ctx.close();
      }
    }
  }
}

const failed = results.filter((r) => !r).length;
console.log(`browser-qa: ${failed ? 'FAIL' : 'PASS'} (${results.length} checks, ${failed} failed)`);
process.exit(failed ? 1 : 0);
