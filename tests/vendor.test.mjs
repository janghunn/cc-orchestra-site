import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const vendor = fileURLToPath(new URL('../kit/vendor.mjs', import.meta.url));
const component = (name) => `paper-kit/src/components/${name}.astro`;
const required = [
  'paper-kit/astro.shared.mjs', 'paper-kit/scripts/stage-fonts.mjs', 'paper-kit/src/layouts/BaseLayout.astro',
  'paper-kit/src/styles/global.css', 'paper-kit/src/lib/ui.ts', 'paper-kit/src/lib/text.ts', 'paper-kit/src/lib/url.ts',
  'paper-kit/src/components/SiteHeader.astro', 'paper-kit/src/components/SiteFooter.astro',
  'paper-kit/src/components/Section.astro', 'paper-kit/src/components/NavList.astro',
  'paper-kit/src/components/SiteMap.astro', 'paper-kit/src/components/Callout.astro',
  'paper-kit/src/components/Card.astro', 'paper-kit/src/components/ScrollRegion.astro',
  'paper-kit/src/components/FigureFrame.astro', 'dist/fonts.css', 'dist/theme.css',
  ...['Geist-Variable.woff2', 'GeistMono-Variable.woff2', 'SCDream4.otf', 'SCDream6.otf',
    'LICENSE-S-Core-Dream.txt', 'LICENSE-S-Core-Dream.png', 'OFL-Geist.txt', 'SHA256SUMS']
    .map((name) => 'assets/fonts/' + name),
];
const kept = component('Card');
const removed = 'paper-kit/content/project.en.json';
const unowned = component('Local');
const incoming = component('Section');

function write(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

/* A minimal fixture repository with real Git blobs and commits. Git only reads the fixture. */
function studioCommits(studio, trees) {
  fs.mkdirSync(path.join(studio, 'refs', 'heads'), { recursive: true });
  function object(type, body) {
    const raw = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
    const hash = createHash('sha1').update(raw).digest('hex');
    write(path.join(studio, 'objects', hash.slice(0, 2), hash.slice(2)), deflateSync(raw));
    return hash;
  }
  function tree(files, prefix = '') {
    const entries = new Map();
    for (const file of files.keys()) {
      const [name, ...parts] = file.slice(prefix.length).split('/');
      entries.set(name, parts.length > 0);
    }
    const sorted = [...entries].sort(([a, aDir], [b, bDir]) =>
      Buffer.compare(Buffer.from(a + (aDir ? '/' : '')), Buffer.from(b + (bDir ? '/' : ''))));
    return object('tree', Buffer.concat(sorted.flatMap(([name, dir]) => {
      const filename = prefix + name;
      const hash = dir
        ? tree(new Map([...files].filter(([p]) => p.startsWith(filename + '/'))), filename + '/')
        : object('blob', Buffer.from(files.get(filename)));
      return [Buffer.from(`${dir ? '40000' : '100644'} ${name}\0`), Buffer.from(hash, 'hex')];
    })));
  }
  const commits = trees.map((files) => object('commit', Buffer.from(
    `tree ${tree(files)}\nauthor Test <test@example.invalid> 1700000000 +0000\ncommitter Test <test@example.invalid> 1700000000 +0000\n\nFixture\n`
  )));
  write(path.join(studio, 'HEAD'), commits[0] + '\n');
  return commits;
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-site-vendor-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'site');
  const kit = path.join(repo, 'kit');
  const studio = path.join(dir, 'studio');
  const manifest = path.join(kit, 'VENDOR.json');
  const entry = (file) => path.join(kit, file);
  fs.mkdirSync(kit, { recursive: true });
  fs.copyFileSync(vendor, entry('vendor.mjs'));
  const files = required.map((file) => [file, 'fixture\n']);
  for (const name of ['SCDream4.otf', 'SCDream6.otf', 'LICENSE-S-Core-Dream.txt']) {
    write(path.join(repo, 'fonts', 'ko', name), 'fixture\n');
  }
  const [old, next] = studioCommits(studio, [
    new Map([...files, [kept, 'old\n'], [removed, 'remove\n']]),
    new Map([...files, [kept, 'new\n'], [removed, 'still upstream\n']]),
  ]);
  function editOwnership(edit) {
    const previous = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    edit(previous.files);
    write(manifest, JSON.stringify(previous));
  }
  function oldSelection() {
    write(entry(removed), 'remove\n');
    editOwnership((owned) => {
      owned[removed] = createHash('sha256').update('remove\n').digest('hex');
    });
  }
  const run = (args, expectedStatus) => {
    const log = path.join(dir, 'vendor.log');
    const fd = fs.openSync(log, 'w');
    let result;
    try {
      result = spawnSync(process.execPath, [entry('vendor.mjs'), ...args, '--studio', studio],
        { cwd: repo, stdio: ['ignore', fd, fd] });
    } finally {
      fs.closeSync(fd);
    }
    const output = fs.readFileSync(log, 'utf8');
    assert.ifError(result.error);
    assert.equal(result.status, expectedStatus, output);
    return output;
  };
  const update = (sha) => run(['update', '--commit', sha], 0);
  const check = () => run(['check'], 0);
  const refuse = (args) => run(args, 1);
  const refused = (sha) => refuse(['update', '--commit', sha]);
  return { repo, entry, manifest, update, check, refuse, refused, old, next, oldSelection, editOwnership };
}

test('an update prunes previously owned demo blobs still present upstream and leaves unowned files alone', (t) => {
  const f = fixture(t);
  f.update(f.old);
  assert.equal(fs.existsSync(f.entry(removed)), false);
  f.oldSelection();
  write(f.entry(unowned), 'local\n');
  f.update(f.next);
  f.update(f.next);
  assert.equal(fs.existsSync(f.entry(removed)), false);
  assert.equal(fs.readFileSync(f.entry(unowned), 'utf8'), 'local\n');
  assert.match(f.refuse(['check']), /Local\.astro/);
  fs.unlinkSync(f.entry(unowned));
  assert.match(f.check(), /PASS/);
});

test('an unowned incoming file with different bytes aborts before a write', (t) => {
  const f = fixture(t);
  f.update(f.old);
  f.oldSelection();
  f.editOwnership((owned) => { delete owned[incoming]; });
  write(f.entry(incoming), 'local\n');
  const before = fs.readFileSync(f.manifest);
  assert.match(f.refused(f.next), /Section\.astro/);
  assert.equal(fs.readFileSync(f.entry(incoming), 'utf8'), 'local\n');
  assert.deepEqual(fs.readFileSync(f.manifest), before);
  assert.equal(fs.readFileSync(f.entry(kept), 'utf8'), 'old\n');
  assert.equal(fs.readFileSync(f.entry(removed), 'utf8'), 'remove\n');
});

test('a missing manifest grants no ownership', (t) => {
  const f = fixture(t);
  write(f.entry(kept), 'local\n');
  assert.match(f.refused(f.old), /Card\.astro/);
  assert.equal(fs.existsSync(f.manifest), false);
  assert.equal(fs.existsSync(f.entry(removed)), false);
  assert.equal(fs.readFileSync(f.entry(kept), 'utf8'), 'local\n');
});

test('an interrupted update resumes from incoming bytes and a completed deletion', (t) => {
  const f = fixture(t);
  f.update(f.old);
  f.oldSelection();
  write(f.entry(kept), 'new\n');
  fs.unlinkSync(f.entry(removed));
  f.update(f.next);
  assert.match(f.check(), /PASS/);
});

test('an interrupted first update accepts incoming bytes without a manifest', (t) => {
  const f = fixture(t);
  write(f.entry(kept), 'old\n');
  assert.equal(fs.existsSync(f.manifest), false);
  f.update(f.old);
  assert.match(f.check(), /PASS/);
});

test('an update refuses local edits to both replaced and removed files', (t) => {
  const f = fixture(t);
  f.update(f.old);
  f.oldSelection();
  const before = fs.readFileSync(f.manifest);
  write(f.entry(kept), 'edited\n');
  assert.match(f.refused(f.next), /Card\.astro/);
  assert.equal(fs.readFileSync(f.entry(kept), 'utf8'), 'edited\n');
  write(f.entry(kept), 'old\n');
  write(f.entry(removed), 'edited\n');
  assert.match(f.refused(f.next), /project\.en\.json/);
  assert.equal(fs.readFileSync(f.entry(removed), 'utf8'), 'edited\n');
  assert.equal(fs.readFileSync(f.entry(kept), 'utf8'), 'old\n');
  assert.deepEqual(fs.readFileSync(f.manifest), before);
});

test('Korean source fonts match the studio without appearing in the vendor tree', (t) => {
  const f = fixture(t);
  f.update(f.old);
  assert.match(f.check(), /3 Korean source blobs match/);
  for (const name of ['SCDream4.otf', 'SCDream6.otf', 'LICENSE-S-Core-Dream.txt']) {
    assert.equal(fs.existsSync(f.entry('assets/fonts/' + name)), false);
  }
  write(path.join(f.repo, 'fonts/ko/SCDream4.otf'), 'changed\n');
  assert.match(f.refuse(['check']), /studio mismatch: fonts\/ko\/SCDream4\.otf/);
});

test('a previous manifest may not claim the vendor tool', (t) => {
  const f = fixture(t);
  f.update(f.old);
  const before = fs.readFileSync(f.entry('vendor.mjs'));
  f.editOwnership((owned) => {
    owned['vendor.mjs'] = createHash('sha256').update(before).digest('hex');
  });
  assert.match(f.refused(f.next), /invalid manifest entry: vendor\.mjs/);
  assert.deepEqual(fs.readFileSync(f.entry('vendor.mjs')), before);
  assert.equal(fs.readFileSync(f.entry(kept), 'utf8'), 'old\n');
});
