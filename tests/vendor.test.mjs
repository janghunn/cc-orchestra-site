import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  const run = (args, expectedStatus, nodeArgs = []) => {
    const log = path.join(dir, 'vendor.log');
    const fd = fs.openSync(log, 'w');
    let result;
    try {
      result = spawnSync(process.execPath, [...nodeArgs, entry('vendor.mjs'), ...args, '--studio', studio],
        { cwd: repo, stdio: ['ignore', fd, fd] });
    } finally {
      fs.closeSync(fd);
    }
    const output = fs.readFileSync(log, 'utf8');
    assert.ifError(result.error);
    assert.equal(result.status, expectedStatus, output);
    if (expectedStatus === null) assert.equal(result.signal, 'SIGKILL', output);
    return output;
  };
  const update = (sha) => run(['update', '--commit', sha], 0);
  const check = () => run(['check'], 0);
  const refuse = (args) => run(args, 1);
  const refused = (sha) => refuse(['update', '--commit', sha]);
  return { repo, entry, manifest, run, update, check, refuse, refused, old, next, oldSelection, editOwnership };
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

const tempName = /^\.vendor-[0-9a-f]{64}\.tmp$/;

function snapshot(f) {
  const kit = f.entry('');
  return new Map(fs.readdirSync(kit, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(kit, file), fs.readFileSync(file)];
    }));
}

function temps(files) {
  return [...files].filter(([file]) => tempName.test(path.basename(file)));
}

function interrupt(f, target, mode) {
  const hook = path.join(f.repo, 'interrupt.mjs');
  write(hook, `
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const target = ${JSON.stringify(target)};
const mode = ${JSON.stringify(mode)};
const kit = path.dirname(process.argv[1]);
if (mode === 'partial') {
  const { openSync, writeFileSync } = fs;
  let tempFd;
  let tempFile;
  fs.openSync = (file, flags, ...args) => {
    const fd = openSync(file, flags, ...args);
    if (flags === 'wx' && /^\\.vendor-[0-9a-f]{64}\\.tmp$/.test(path.basename(file))) {
      tempFd = fd;
      tempFile = file;
    }
    return fd;
  };
  fs.writeFileSync = (file, bytes, ...args) => {
    if (file === tempFd && tempFd !== undefined) {
      tempFd = undefined;
      const hash = createHash('sha256').update(target).update('\\0').update(bytes).digest('hex');
      if (tempFile === path.join(kit, path.dirname(target), '.vendor-' + hash + '.tmp')) {
        writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)), ...args);
        process.kill(process.pid, 'SIGKILL');
      }
    }
    return writeFileSync(file, bytes, ...args);
  };
} else {
  const { renameSync } = fs;
  fs.renameSync = (from, to) => {
    if (to === path.join(kit, target) && /^\\.vendor-[0-9a-f]{64}\\.tmp$/.test(path.basename(from))) {
      process.kill(process.pid, 'SIGKILL');
    }
    return renameSync(from, to);
  };
}
`);
  f.run(['update', '--commit', f.old], null, ['--import', pathToFileURL(hook).href]);
}

test('an update preserves an unlisted editor backup beside vendored files', (t) => {
  const f = fixture(t);
  f.update(f.old);
  const backup = f.entry('paper-kit/src/lib/rich.ts.orig');
  const bytes = Buffer.from([0, 0xff, 0xe3, 10]);
  write(backup, bytes);
  f.update(f.next);
  assert.deepEqual(fs.readFileSync(backup), bytes);
  assert.match(f.refuse(['check']), /unlisted kit file: paper-kit\/src\/lib\/rich\.ts\.orig/);
  fs.unlinkSync(backup);
  assert.match(f.check(), /PASS/);
});

for (const [target, mode] of [[kept, 'partial'], ['VENDOR.json', 'rename']]) {
  test(`a first update resumes at the same commit after interruption writing ${target}`, (t) => {
    const f = fixture(t);
    interrupt(f, target, mode);
    const before = snapshot(f);
    assert.equal(before.has('VENDOR.json'), false);
    const leftovers = temps(before);
    assert.equal(leftovers.length, 1);
    const [[temp, bytes]] = leftovers;
    assert.equal(path.dirname(temp), path.dirname(target));
    if (mode === 'partial') assert.deepEqual(bytes, Buffer.from('ol'));
    else assert.equal(JSON.parse(bytes).commit, f.old);

    f.update(f.old);
    const after = snapshot(f);
    assert.deepEqual(temps(after), []);
    assert.deepEqual(after.get(kept), Buffer.from('old\n'));
    if (mode === 'rename') assert.deepEqual(after.get('VENDOR.json'), bytes);
    assert.match(f.check(), /PASS/);
  });

  test(`a retry at another commit preserves the interrupted ${target} update byte for byte`, (t) => {
    const f = fixture(t);
    interrupt(f, target, mode);
    const before = snapshot(f);
    const leftovers = temps(before);
    assert.equal(leftovers.length, 1);
    const [[temp]] = leftovers;
    assert.ok(f.refused(f.next).includes(`file named like a vendor temporary file blocks the update: ${temp};`));
    assert.deepEqual(snapshot(f), before);

    f.update(f.old);
    f.update(f.next);
    assert.deepEqual(fs.readFileSync(f.entry(kept)), Buffer.from('new\n'));
    assert.match(f.check(), /PASS/);
  });
}

test('a foreign temp-shaped file blocks an update and a legacy temp stays unlisted', (t) => {
  const f = fixture(t);
  f.update(f.old);
  const foreign = `paper-kit/src/lib/.vendor-${'0'.repeat(64)}.tmp`;
  const legacy = 'paper-kit/src/lib/.ui.ts.9e607710-4c1f-40ca-aa3e-c54b4fe794d9.tmp';
  const legacyBytes = Buffer.from([0xff, 0, 0x80]);
  write(f.entry(foreign), '');
  write(f.entry(legacy), legacyBytes);
  const before = snapshot(f);
  assert.ok(f.refused(f.next).includes(`file named like a vendor temporary file blocks the update: ${foreign};`));
  assert.deepEqual(snapshot(f), before);
  fs.unlinkSync(f.entry(foreign));
  f.update(f.next);
  assert.deepEqual(fs.readFileSync(f.entry(legacy)), legacyBytes);
  assert.ok(f.refuse(['check']).includes(`unlisted kit file: ${legacy}`));
});

test('unrelated temp-shaped directories and links do not block an update', (t) => {
  const f = fixture(t);
  f.update(f.old);
  const file = f.entry(`paper-kit/src/lib/.vendor-${'0'.repeat(64)}.tmp/keep.txt`);
  const bytes = Buffer.from([0xff, 0, 0x80]);
  write(file, bytes);
  const outside = path.join(f.repo, 'outside-kit', `.vendor-${'1'.repeat(64)}.tmp`);
  write(outside, bytes);
  const link = f.entry(`paper-kit/src/lib/.vendor-${'2'.repeat(64)}.tmp`);
  fs.symlinkSync(path.dirname(outside), link);
  f.update(f.next);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(fs.readFileSync(outside), bytes);
  assert.equal(fs.readlinkSync(link), path.dirname(outside));
  assert.deepEqual(fs.readFileSync(f.entry(kept)), Buffer.from('new\n'));
});

function aliasListing(f, target, spelling) {
  const hook = path.join(f.repo, 'alias-listing.mjs');
  write(hook, `
import fs from 'node:fs';
import path from 'node:path';

const directory = ${JSON.stringify(path.dirname(f.entry(target)))};
const name = ${JSON.stringify(path.basename(target))};
const spelling = ${JSON.stringify(spelling)};
const alias = path.join(directory, spelling);
const original = path.join(directory, name);
const { readdirSync } = fs;
fs.readdirSync = (dir, options) => {
  const entries = readdirSync(dir === alias ? original : dir, options);
  if (dir !== directory) return entries;
  return entries.map((entry) => {
    if (typeof entry === 'string') return entry === name ? spelling : entry;
    if (entry.name === name) entry.name = spelling;
    return entry;
  });
};
`);
  return ['--import', pathToFileURL(hook).href];
}

test('an incoming spelling alias is refused even when its bytes match', (t) => {
  const f = fixture(t);
  write(f.entry(kept), 'old\n');
  const before = snapshot(f);
  const output = f.run(['update', '--commit', f.old], 1, aliasListing(f, kept, 'card.astro'));
  assert.ok(output.includes(`unowned file would be overwritten: ${kept}`));
  assert.deepEqual(snapshot(f), before);
});

test('an obsolete path with a spelling alias in its parent is preserved', (t) => {
  const f = fixture(t);
  f.update(f.old);
  f.oldSelection();
  const before = fs.readFileSync(f.entry(removed));
  f.run(['update', '--commit', f.next], 0, aliasListing(f, path.dirname(removed), 'Content'));
  assert.deepEqual(fs.readFileSync(f.entry(removed)), before);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.manifest)).files, removed), false);
  assert.deepEqual(fs.readFileSync(f.entry(kept)), Buffer.from('new\n'));
});

test('an absent incoming file is refused when its parent has a different spelling', (t) => {
  const f = fixture(t);
  write(f.entry('dist/keep.txt'), 'keep\n');
  const before = snapshot(f);
  const output = f.run(['update', '--commit', f.old], 1, aliasListing(f, 'dist', 'Dist'));
  assert.match(output, /^vendor: FAIL: kit path has a different spelling on disk: dist$/m);
  const after = snapshot(f);
  assert.deepEqual(after, before);
  assert.deepEqual(temps(after), []);
});
