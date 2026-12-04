import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const theme = fs.readFileSync(path.join(root, 'kit/dist/theme.css'), 'utf8');
const site = fs.readFileSync(path.join(root, 'src/css/site.css'), 'utf8');

function run(t, rule = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-contrast-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tokens = path.join(dir, 'tokens.css');
  fs.writeFileSync(tokens, theme);
  fs.writeFileSync(path.join(dir, 'site.css'), site + '\n' + rule);
  const log = path.join(dir, 'output');
  const fd = fs.openSync(log, 'wx', 0o600);
  try {
    const result = spawnSync(process.execPath, ['scripts/contrast.mjs', '--tokens', tokens, '--quiet'], {
      cwd: root, stdio: ['ignore', fd, fd],
    });
    assert.ifError(result.error);
    return { status: result.status, stdout: fs.readFileSync(log, 'utf8') };
  } finally {
    fs.closeSync(fd);
  }
}

test('kit OKLCH colors, teal hex overrides and chained figure tokens pass in both themes', (t) => {
  const result = run(t, '.figure-probe { color: var(--ink); background: var(--surface); }');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /contrast: PASS \(\d+ pair checks, 0 below minimum, 0 unresolved\)/);
});

test('dark-only color collision fails the minimum', (t) => {
  const result = run(t, ':root[data-theme="dark"] { --color-accent-text: var(--color-bg); }');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /dark \| accent on bg \[text\] \| 1\.00:1 \| 4\.5:1 \| FAIL/);
});

test('missing, cyclic and malformed figure colors fail rather than grade as resolved', (t) => {
  const result = run(t, `
    :root { --probe-a: var(--probe-b); --probe-b: var(--probe-a); }
    .missing { color: var(--unknown); background: var(--bg); }
    .cyclic { color: var(--probe-a); background: var(--bg); }
    .malformed { color: oklch(0.2 0.03 broken); background: var(--bg); }
  `);
  assert.equal(result.status, 1);
  for (const selector of ['missing', 'cyclic', 'malformed']) {
    for (const theme of ['light', 'dark']) {
      assert.ok(result.stdout.includes(`${theme} | site.css: .${selector} [text] | n/a | 4.5:1 | UNRESOLVED`), result.stdout);
    }
  }
  assert.match(result.stdout, /contrast: FAIL .*6 unresolved/);
});
