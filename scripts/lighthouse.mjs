// Lighthouse (pinned devDependency, default mobile config) against the local static server.
// Usage: node scripts/lighthouse.mjs      Env: DIST (default dist), CHROME_PATH (default
// /usr/bin/google-chrome), LH_RUNS (runs per page, default 3; the median score per category counts).
// Thresholds per content page (/, /ko/, /cc-orch/, /ko/cc-orch/, /cc-orch/workflow/, /ko/cc-orch/workflow/,
// /cc-orch/guide/, /ko/cc-orch/guide/, /cc-doc/, /ko/cc-doc/; the redirect pages at the old addresses are not audited):
// Performance >= 95, Accessibility = 100, Best Practices >= 95, SEO >= 95. Reports go to
// .lighthouse/<page>-<run>.json (git-ignored), one file per page and run. Prints "LIGHTHOUSE <path> PASS|FAIL ...".
// Exit 0 all PASS, 1 any FAIL, 77 environment unavailable (no Chrome, or no loopback socket).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.resolve(ROOT, process.env.DIST || 'dist');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const RUNS = Math.max(1, Number(process.env.LH_RUNS || 3));
const args = process.argv.slice(2);
const options = new Map();
for (let i = 0; i < args.length; i += 2) {
  const [flag, value] = args.slice(i, i + 2);
  if (!['--compare', '--out'].includes(flag) || !value || value.startsWith('--') || options.has(flag)) {
    throw new Error('usage: lighthouse.mjs [--compare SHA] [--out DIR]');
  }
  options.set(flag, value);
}
const OUT = path.resolve(options.get('--out') || path.join(ROOT, '.lighthouse'));
const CLI = path.join(ROOT, 'node_modules/lighthouse/cli/index.js');
const MIN = { performance: 95, accessibility: 100, 'best-practices': 95, seo: 95 };
// [report-file slug, path below the server root]
const PAGES = [
  ['project-en', ''],
  ['project-ko', 'ko/'],
  ['overview-en', 'cc-orch/'],
  ['overview-ko', 'ko/cc-orch/'],
  ['workflow-en', 'cc-orch/workflow/'],
  ['workflow-ko', 'ko/cc-orch/workflow/'],
  ['guide-en', 'cc-orch/guide/'],
  ['guide-ko', 'ko/cc-orch/guide/'],
  ['doc-en', 'cc-doc/'],
  ['doc-ko', 'ko/cc-doc/'],
];

if (!fs.existsSync(CHROME)) {
  console.log(`LIGHTHOUSE SKIP no Chrome at ${CHROME}`);
  process.exit(77);
}
if (!fs.existsSync(CLI)) {
  console.log('LIGHTHOUSE FAIL lighthouse is not installed (run npm ci)');
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });

function run(url, file, preset) {
  return new Promise((resolve) => {
    const args = [
      CLI,
      url,
      '--output=json',
      `--output-path=${file}`,
      '--only-categories=performance,accessibility,best-practices,seo',
      '--chrome-flags=--headless=new --no-sandbox --disable-gpu',
      '--quiet',
      ...(preset === 'desktop' ? ['--preset=desktop'] : []),
    ];
    const p = spawn(process.execPath, args, { env: { ...process.env, CHROME_PATH: CHROME }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => resolve({ code: `launch failed: ${e.code || e.message}`, err: String(e.message || e) }));
    p.on('close', (code, signal) => resolve({ code: signal ? `killed by ${signal}` : code, err }));
  });
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

async function start(dir) {
  try {
    return await startServer(dir);
  } catch (error) {
    if (/EPERM|EACCES|EADDRNOTAVAIL/.test(String(error.code || error.message))) {
      console.log(`LIGHTHOUSE SKIP cannot listen on loopback: ${error.code || error.message}`);
      process.exitCode = 77;
      return null;
    }
    throw error;
  }
}

const buildRevision = (revision, dir) => execFileSync('python3',
  ['scripts/content_diff.py', '--build-baseline', dir, '--revision', revision],
  { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function validateReport(report, url, preset, categories) {
  if (report.runtimeError) throw new Error(`runtimeError ${report.runtimeError.code}`);
  if (report.requestedUrl !== url || report.finalDisplayedUrl !== url || report.mainDocumentUrl !== url) {
    throw new Error('report URL does not match the served page');
  }
  if (report.configSettings?.formFactor !== preset || report.configSettings?.screenEmulation?.mobile !== (preset === 'mobile')) {
    throw new Error(`report is not the ${preset} preset`);
  }
  for (const id of categories) {
    const score = report.categories?.[id]?.score;
    if (!Number.isFinite(score) || score < 0 || score > 1) throw new Error(`invalid ${id} score`);
  }
}

async function compare(revision) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lighthouse-'));
  const servers = [];
  try {
    const output = fs.mkdtempSync(path.join(OUT, 'compare-'));
    const revisions = {};
    for (const [label, ref] of [['baseline', revision], ['current', 'HEAD']]) {
      const dir = path.join(scratch, label);
      const sha = buildRevision(ref, dir);
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`invalid ${label} revision from build: ${sha}`);
      const server = await start(dir);
      if (!server) return;
      servers.push(server);
      revisions[label] = { sha, server };
    }
    const categories = ['performance', 'accessibility'];
    const presets = ['mobile', 'desktop'];
    const samples = [];
    const rows = [];
    for (const [name, route] of PAGES.slice(0, 4)) {
      for (const preset of presets) {
        const medians = {};
        for (const [label, { sha, server }] of Object.entries(revisions)) {
          const url = server.url + route;
          const runs = [];
          for (let i = 1; i <= 3; i++) {
            const basename = `${name}-${preset}-${label}-${sha.slice(0, 12)}-${i}.json`;
            const file = path.join(output, basename);
            const { code, err } = await run(url, file, preset);
            try {
              if (code !== 0) throw new Error(`exit ${code}: ${err.trim().split('\n').at(-1) || ''}`);
              const report = JSON.parse(fs.readFileSync(file, 'utf8'));
              validateReport(report, url, preset, categories);
              runs.push(report);
              samples.push({ route: '/' + route, preset, label, sha, url, file: basename });
            } catch (error) {
              console.log(`LIGHTHOUSE-COMPARE invalid sample ${basename}: ${error.message}`);
            }
          }
          medians[label] = runs.length === 3 ? Object.fromEntries(categories.map((key) => [
            key, median(runs.map((result) => result.categories[key].score)),
          ])) : null;
        }
        for (const category of categories) {
          const baseline = medians.baseline?.[category], current = medians.current?.[category];
          rows.push({ route: '/' + route, preset, category, baseline, current,
            pass: baseline !== undefined && current !== undefined && current >= baseline });
        }
      }
    }
    fs.writeFileSync(path.join(output, 'comparison.json'), JSON.stringify({ samples, rows }, null, 2) + '\n', { flag: 'wx' });
    console.log('route | preset | category | baseline | current | result');
    for (const r of rows) console.log(`${r.route} | ${r.preset} | ${r.category} | ${r.baseline ?? 'missing'} | ${r.current ?? 'missing'} | ${r.pass ? 'PASS' : 'FAIL'}`);
    const pass = rows.length === 16 && rows.every((r) => r.pass);
    console.log(`LIGHTHOUSE-COMPARE: ${pass ? 'PASS' : 'FAIL'} (${samples.length}/48 reports in ${output})`);
    if (!pass) process.exitCode = 1;
  } finally {
    for (const server of servers) await server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (options.has('--compare')) {
  try {
    await compare(options.get('--compare'));
  } catch (error) {
    console.log(`LIGHTHOUSE-COMPARE: FAIL (${error.message})`);
    process.exitCode = 1;
  }
} else {
  const server = await start(DIST);
  if (server) await thresholds(server);
}

async function thresholds(server) {
  let failed = 0;
  try {
    for (const [name, rel] of PAGES) {
      const url = server.url + rel;
      const scores = { performance: [], accessibility: [], 'best-practices': [], seo: [] };
      const notes = [];
      for (let i = 1; i <= RUNS; i++) {
        const file = path.join(OUT, `${name}-${i}.json`);
        fs.rmSync(file, { force: true });
        const { code, err } = await run(url, file);
        if (code !== 0 || !fs.existsSync(file)) {
          notes.push(`run ${i} exit ${code}: ${err.trim().split('\n').slice(-1)[0] || ''}`);
          continue;
        }
        const lhr = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (lhr.requestedUrl !== url && lhr.finalDisplayedUrl !== url && lhr.mainDocumentUrl !== url) {
          notes.push(`run ${i} report is for another URL`);
          continue;
        }
        if (lhr.runtimeError) notes.push(`run ${i} runtimeError ${lhr.runtimeError.code}`);
        for (const k of Object.keys(scores)) scores[k].push(Math.round((lhr.categories[k]?.score ?? 0) * 100));
        if (i === RUNS || RUNS === 1) {
          const failing = Object.values(lhr.audits)
            .filter((a) => a.score !== null && a.score < 1 && a.scoreDisplayMode !== 'informative' && a.scoreDisplayMode !== 'manual')
            .map((a) => `${a.id}=${a.score}`);
          if (failing.length) notes.push(`audits below 1 (last run): ${failing.slice(0, 12).join(', ')}`);
          const m = lhr.audits.metrics?.details?.items?.[0];
          if (m) notes.push(`LCP ${Math.round(m.largestContentfulPaint)} ms, CLS ${m.cumulativeLayoutShift?.toFixed(3)}, TBT ${Math.round(m.totalBlockingTime)} ms`);
        }
      }
      const med = {};
      let ok = scores.performance.length > 0;
      for (const [k, xs] of Object.entries(scores)) {
        med[k] = xs.length ? median(xs) : 0;
        if (med[k] < MIN[k]) ok = false;
      }
      if (!ok) failed++;
      console.log(
        `LIGHTHOUSE /${rel} ${ok ? 'PASS' : 'FAIL'} median of ${scores.performance.length} run(s): ` +
          `P ${med.performance} A ${med.accessibility} BP ${med['best-practices']} SEO ${med.seo} ` +
          `(runs P ${scores.performance.join('/')}, A ${scores.accessibility.join('/')}, BP ${scores['best-practices'].join('/')}, SEO ${scores.seo.join('/')})` +
          (notes.length ? `; ${notes.join('; ')}` : ''),
      );
    }
  } finally {
    await server.close();
  }
  console.log(`lighthouse: ${failed ? 'FAIL' : 'PASS'} (thresholds P>=95 A=100 BP>=95 SEO>=95, mobile)`);
  process.exitCode = failed ? 1 : 0;
}
