#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.dirname(fileURLToPath(import.meta.url));
const STUDIO = 'web-style-studio';
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MANIFEST = 'VENDOR.json';
const TEMP = /^\.vendor-[0-9a-f]{64}\.tmp$/;

export const koreanSourceFiles = ['SCDream4.otf', 'SCDream6.otf', 'LICENSE-S-Core-Dream.txt'];
const koreanSourcePaths = koreanSourceFiles.map((name) => 'assets/fonts/' + name);
// Exact shell imports and stage assets. Keep demo dependencies out of the public source tree.
const required = new Set([
  'paper-kit/astro.shared.mjs', 'paper-kit/scripts/stage-fonts.mjs',
  'paper-kit/src/layouts/BaseLayout.astro', 'paper-kit/src/styles/global.css',
  ...['ui', 'text', 'url'].map((name) => `paper-kit/src/lib/${name}.ts`),
  ...['SiteHeader', 'SiteFooter', 'Section', 'NavList', 'SiteMap', 'Callout', 'Card', 'ScrollRegion', 'FigureFrame']
    .map((name) => `paper-kit/src/components/${name}.astro`),
  'dist/fonts.css', 'dist/theme.css',
  ...['Geist-Variable.woff2', 'GeistMono-Variable.woff2', 'LICENSE-S-Core-Dream.png', 'OFL-Geist.txt', 'SHA256SUMS']
    .map((name) => 'assets/fonts/' + name),
]);
const safe = (file) => file.split('/').every((part) => /^[\w.-]+$/.test(part) && !['.', '..', '.git'].includes(part));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

/* flock locks the inherited open-file description until this process closes fd. Keep
   the inode between invocations so queued readers and writers always share a lock. */
export function withLock(target, mode, action) {
  const file = path.join(path.dirname(target), `.${path.basename(target)}.cc-site-lock`);
  const { O_CREAT, O_RDWR, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_CREAT | O_RDWR | O_NOFOLLOW | O_NONBLOCK, 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`not a lock file: ${file}`);
    const result = spawnSync('flock', [`--${mode}`, '3'], { stdio: ['ignore', 'ignore', 'inherit', fd] });
    if (result.status !== 0) throw new Error(`cannot lock ${target}: ${result.error?.message ?? result.status ?? result.signal}`);
    return action();
  } finally {
    fs.closeSync(fd);
  }
}

function git(studio, ...args) {
  return execFileSync('git', ['-C', studio, ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
}

function studioFiles(studio, commit) {
  if (!SHA.test(commit)) throw new Error('expected a full studio commit SHA');
  const entries = git(studio, 'ls-tree', '-rz', commit).toString().split('\0').filter(Boolean);
  const files = new Map();
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const file = entry.slice(tab + 1);
    if (!required.has(file)) continue;
    if (!safe(file) || !/^100(?:644|755) blob /.test(entry.slice(0, tab))) throw new Error(`invalid studio file: ${file}`);
    files.set(file, git(studio, 'show', `${commit}:${file}`));
  }
  for (const file of required) if (!files.has(file)) throw new Error(`missing from studio commit: ${file}`);
  for (const [index, name] of koreanSourceFiles.entries()) {
    const file = path.join(KIT, '..', 'fonts', 'ko', name);
    if (!stat(file)?.isFile() || !fs.readFileSync(file).equals(git(studio, 'show', `${commit}:${koreanSourcePaths[index]}`))) {
      throw new Error(`studio mismatch: fonts/ko/${name}`);
    }
  }
  return files;
}

function workspaceFile(file) {
  let target = KIT;
  const parts = file.split('/');
  for (const part of parts.slice(0, -1)) {
    target = path.join(target, part);
    const info = stat(target);
    if (!info) return undefined;
    if (!info.isDirectory()) throw new Error(`expected directory for ${file}`);
  }
  target = path.join(KIT, file);
  const info = stat(target);
  if (!info) return undefined;
  if (!info.isFile()) throw new Error(`expected regular file: ${file}`);
  return fs.readFileSync(target);
}

function readManifest(optional) {
  const bytes = workspaceFile(MANIFEST);
  if (bytes === undefined && optional) return { files: {} };
  const manifest = bytes && JSON.parse(bytes);
  if (manifest?.studio !== STUDIO || !SHA.test(manifest.commit ?? '') ||
      !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error(`invalid kit/${MANIFEST}`);
  }
  for (const [file, hash] of Object.entries(manifest.files)) {
    // A previous manifest can own legacy blobs that the current shell no longer selects.
    if (!safe(file) || !/^(?:paper-kit|assets\/fonts|dist)\//.test(file) ||
        typeof hash !== 'string' || !DIGEST.test(hash)) {
      throw new Error(`invalid manifest entry: ${file}`);
    }
  }
  return manifest;
}

function tempPath(file, bytes) {
  const hash = createHash('sha256').update(file).update('\0').update(bytes).digest('hex');
  return path.join(KIT, path.dirname(file), `.vendor-${hash}.tmp`);
}

function replace(file, bytes) {
  const target = path.join(KIT, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = tempPath(file, bytes);
  let created = false;
  try {
    const fd = fs.openSync(temp, 'wx');
    created = true;
    try {
      fs.writeFileSync(fd, bytes);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
    created = false;
  } finally {
    if (created) fs.rmSync(temp, { force: true });
  }
}

function update(studio, commit) {
  const previous = readManifest(true).files;
  const incoming = studioFiles(studio, commit);
  const files = Object.fromEntries([...incoming].map(([file, bytes]) => [file, digest(bytes)]));
  const manifest = Buffer.from(JSON.stringify({ studio: STUDIO, commit, files }, null, 2) + '\n');
  const writes = new Map([...incoming, [MANIFEST, manifest]].map(([file, bytes]) => [tempPath(file, bytes), bytes]));
  const leftovers = [];
  const listings = new Map();
  const directories = [KIT];
  while (directories.length) {
    const directory = directories.pop();
    const names = new Set();
    listings.set(directory, names);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      names.add(entry.name);
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) directories.push(candidate);
      if (!TEMP.test(entry.name)) continue;
      const file = path.relative(KIT, candidate);
      if (incoming.has(file) || Object.hasOwn(previous, file)) continue;
      if (!entry.isFile() && !writes.has(candidate)) continue;
      const bytes = writes.get(candidate);
      const info = stat(candidate);
      if (bytes && info?.isFile() && info.size <= bytes.length &&
          fs.readFileSync(candidate).equals(bytes.subarray(0, info.size))) {
        leftovers.push(candidate);
      } else {
        throw new Error(`file named like a vendor temporary file blocks the update: ${file}; if an update was interrupted, rerun it at its own commit, otherwise move the file out of kit/`);
      }
    }
  }

  function hasExactPath(file) {
    let directory = KIT;
    for (const part of file.split('/')) {
      if (!listings.get(directory)?.has(part)) return false;
      directory = path.join(directory, part);
    }
    return true;
  }

  const changes = [];
  for (const [file, bytes] of incoming) {
    const current = workspaceFile(file);
    if (current !== undefined) {
      if (!hasExactPath(file)) throw new Error(`unowned file would be overwritten: ${file}`);
      if (current.equals(bytes)) continue;
      if (!Object.hasOwn(previous, file)) throw new Error(`unowned file would be overwritten: ${file}`);
      if (digest(current) !== previous[file]) throw new Error(`locally edited file: ${file}`);
    } else {
      let directory = KIT;
      for (const part of file.split('/').slice(0, -1)) {
        const exact = listings.get(directory)?.has(part);
        directory = path.join(directory, part);
        if (exact) continue;
        if (!stat(directory)) break;
        throw new Error(`kit path has a different spelling on disk: ${path.relative(KIT, directory)}`);
      }
    }
    changes.push([file, bytes]);
  }
  const obsolete = [];
  for (const [file, hash] of Object.entries(previous)) {
    if (incoming.has(file)) continue;
    const current = workspaceFile(file);
    if (current === undefined || !hasExactPath(file)) continue;
    if (digest(current) !== hash) throw new Error(`locally edited file: ${file}`);
    obsolete.push(file);
  }

  for (const file of leftovers) fs.unlinkSync(file);
  for (const [file, bytes] of changes) replace(file, bytes);
  for (const file of obsolete) fs.unlinkSync(path.join(KIT, file));
  replace(MANIFEST, manifest);
  console.log(`vendor update: PASS (${incoming.size} files, studio ${commit})`);
}

function check(studio) {
  const manifest = readManifest(false);
  const expected = studioFiles(studio, manifest.commit);
  const listed = new Set(['vendor.mjs', MANIFEST, ...Object.keys(manifest.files)]);
  for (const [file, bytes] of expected) {
    if (!Object.hasOwn(manifest.files, file)) throw new Error(`missing manifest entry: ${file}`);
    const actual = workspaceFile(file);
    if (!actual?.equals(bytes) || digest(actual) !== manifest.files[file]) throw new Error(`studio or manifest mismatch: ${file}`);
  }
  for (const file of Object.keys(manifest.files)) if (!expected.has(file)) throw new Error(`unexpected manifest entry: ${file}`);
  for (const entry of fs.readdirSync(KIT, { withFileTypes: true, recursive: true })) {
    const file = path.relative(KIT, path.join(entry.parentPath, entry.name));
    if (entry.isDirectory()) continue;
    if (!entry.isFile() || !listed.has(file)) throw new Error(`unlisted kit file: ${file}`);
  }
  console.log(`vendor check: PASS (${expected.size} files, studio ${manifest.commit}, 3 Korean source blobs match)`);
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  const usage = 'usage: vendor.mjs update --studio REPO --commit SHA | check --studio REPO';
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!['--studio', '--commit'].includes(flag) || !value || value.startsWith('--') || flags.has(flag)) throw new Error(usage);
    flags.set(flag, value);
  }
  const studio = flags.get('--studio');
  const commit = flags.get('--commit');
  if (!studio || (command === 'update' ? !commit : command !== 'check' || commit)) throw new Error(usage);
  withLock(KIT, command === 'update' ? 'exclusive' : 'shared', () => command === 'update' ? update(studio, commit) : check(studio));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(`vendor: FAIL: ${error.message}`);
    process.exitCode = 1;
  }
}
