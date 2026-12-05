#!/usr/bin/env node
/* Assemble the static site in an isolated Astro stage and publish a complete output tree.
   Usage: node scripts/build.mjs [--out DIR | --compare DIR] [--content-dir DIR] [--facts FILE]
   SITE_URL supplies the two absolute hreflang links on each content page. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { decodeHTMLAttribute, decodeHTMLStrict } from 'entities';
import { init as initModuleLexer, parse as parseModules } from 'es-module-lexer';
import { parseAst, transformWithEsbuild } from 'vite';
import { koreanSourceFiles, withLock } from '../kit/vendor.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLACEHOLDER_URL = 'https://example.invalid/cc-orchestra-site/';
const LANGS = ['en', 'ko'];
const GATE_IDS = ['self-check', 'codex-verify', 'codex-review', 'claude-verifier'];
const GATE_FAMILY = { 'self-check': 'a', 'codex-verify': 'b', 'codex-review': 'b', 'claude-verifier': 'a' };
const DEFAULT_RISK = 'normal';
/* Every output carries this marker; an existing --out dir is replaced only if it has it (or is empty). */
const MARKER = '.cc-site-build';
const MARKER_TEXT = 'cc-orchestra-site build output (scripts/build.mjs); safe to delete with the rest of this directory\n';
const PREVIOUS_OWNER = '.cc-site-previous-owner';
const SOURCE_DIRS = ['src', 'content', 'scripts', 'fonts', 'tests', '.github', 'design', 'kit', 'node_modules'];
/* The pages. Per page: copy table per language (in --content-dir) and route: the page's directory
   inside each language tree ("" = the root; KO pages live under ko/). Output path, asset prefix, language
   toggle, hreflang URLs, the EN-only redirect target (koTarget = the EN toggle, see head.js) and every
   same-language link are derived from the routes (pageVars below).
   unusedOk: copy keys the page does not render on purpose; any other key no component reads fails the
   build. meta.langName: the page's own language name (the toggle shows the other one); footer.fontLink:
   renders only next to the KO-only font credit (empty on EN); lifecycle.tree.0.1: the overview root row's
   empty note (the root folder is shown in the panel head).
   view: the overview's computed view data (risk levels, gate cells, Viz B curves); every page gets $isKo, $nav.
   forwardFrom: the page whose rendered ids (minus this page's own) this page forwards to that page's route
   when the address has one of them as its #hash (old overview fragments on the project page, see head.js).
   moved: this page's copy holds moved.*, the text of the redirect pages. */
// The kit theme toggle names its state. The old action labels are unused.
const UNUSED_META = ['meta.langName', 'meta.themeToDark', 'meta.themeToLight', 'footer.fontLink'];
const PAGES = [
  {
    id: 'project',
    content: { en: 'project.en.json', ko: 'project.ko.json' },
    route: '',
    unusedOk: UNUSED_META,
    view: false,
    forwardFrom: 'overview',
    moved: true
  },
  {
    id: 'overview',
    content: { en: 'en.json', ko: 'ko.json' },
    route: 'cc-orch/',
    unusedOk: [...UNUSED_META, 'lifecycle.tree.0.1'],
    view: true
  },
  {
    id: 'workflow',
    content: { en: 'workflow.en.json', ko: 'workflow.ko.json' },
    route: 'cc-orch/workflow/',
    unusedOk: UNUSED_META,
    view: false
  },
  {
    id: 'guide',
    content: { en: 'guide.en.json', ko: 'guide.ko.json' },
    route: 'cc-orch/guide/',
    unusedOk: UNUSED_META,
    view: false
  },
  {
    id: 'doc',
    content: { en: 'doc.en.json', ko: 'doc.ko.json' },
    route: 'cc-doc/',
    unusedOk: UNUSED_META,
    view: false
  }
];
/* the cc-orch edition: its overview first; the other pages of the edition are its tabs */
const ORCH_PAGES = ['overview', 'workflow', 'guide'];
const DOC_PAGES = ['doc'];
/* Redirect pages at the old addresses of the moved pages: output, language (whose moved.* copy it shows) and
   the new address relative to the output. Each holds a meta refresh, a script that keeps ?query and #hash,
   and a visible link; no hreflang pair and no SITE_URL. */
const REDIRECTS = [
  { out: 'workflow/index.html', lang: 'en', target: '../cc-orch/workflow/' },
  { out: 'guide/index.html', lang: 'en', target: '../cc-orch/guide/' },
  { out: 'ko/workflow/index.html', lang: 'ko', target: '../cc-orch/workflow/' },
  { out: 'ko/guide/index.html', lang: 'ko', target: '../cc-orch/guide/' }
];
const REDIRECT_TEMPLATE = `<!doctype html>
<html lang="{{lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url={{target}}">
<title>{{a:moved.title}}</title>
<script>location.replace("{{target}}" + location.search + location.hash);</script>
</head>
<body>
<p>{{t:moved.text}} <a href="{{target}}">{{t:moved.link}}</a></p>
</body>
</html>
`;

class BuildError extends Error {}
function fail(msg) { throw new BuildError(msg); }

/* ---------- arguments ---------- */
function parseArgs(argv) {
  const opts = { out: path.join(REPO, 'dist'), contentDir: path.join(REPO, 'content'), facts: path.join(REPO, 'facts.json') };
  const names = { '--out': 'out', '--compare': 'compare', '--content-dir': 'contentDir', '--facts': 'facts' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = eq > -1 ? a.slice(0, eq) : a;
    if (!Object.hasOwn(names, flag)) fail(`unknown argument: ${a}`);
    const val = eq > -1 ? a.slice(eq + 1) : argv[++i];
    if (!val) fail(`missing value for ${flag}`);
    opts[names[flag]] = path.resolve(process.cwd(), val);
  }
  if (opts.compare && argv.some((a) => a === '--out' || a.startsWith('--out='))) fail('--out and --compare are mutually exclusive');
  return opts;
}

/* ---------- helpers ---------- */
const read = (p) => {
  try { return fs.readFileSync(p, 'utf8'); } catch (e) { fail(`cannot read ${path.relative(REPO, p) || p}: ${e.code || e.message}`); }
};
function readJson(p) {
  const s = read(p);
  try { return JSON.parse(s); } catch (e) { fail(`invalid JSON in ${p}: ${e.message}`); }
}
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const gz = (buf) => zlib.gzipSync(buf, { level: 9 }).length;

/* Own properties only: `in` would resolve toString, constructor, ... through Object.prototype. */
function getPath(obj, segs) {
  let cur = obj;
  for (const s of segs) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, s)) return { found: false };
    cur = cur[s];
  }
  return { found: true, value: cur };
}

/* Same keys, same types, same array lengths in both languages. */
function compareShape(a, b, where, out) {
  if (Array.isArray(a) !== Array.isArray(b) || isObj(a) !== isObj(b) || typeof a !== typeof b) {
    out.push(`${where || '(root)'}: different type in en and ko`);
    return;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) out.push(`${where}: array length ${a.length} (en) vs ${b.length} (ko)`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) compareShape(a[i], b[i], `${where}.${i}`, out);
  } else if (isObj(a)) {
    for (const k of Object.keys(a)) if (!Object.hasOwn(b, k)) out.push(`${where ? where + '.' : ''}${k}: present in en only`);
    for (const k of Object.keys(b)) if (!Object.hasOwn(a, k)) out.push(`${where ? where + '.' : ''}${k}: present in ko only`);
    for (const k of Object.keys(a)) if (Object.hasOwn(b, k)) compareShape(a[k], b[k], where ? `${where}.${k}` : k, out);
  }
}

/* [path, value] for every leaf (keys may themselves contain dots, as in _claims) */
function leaves(v, prefix, out) {
  if (Array.isArray(v)) v.forEach((x, i) => leaves(x, `${prefix}.${i}`, out));
  else if (isObj(v)) for (const k of Object.keys(v)) leaves(v[k], prefix ? `${prefix}.${k}` : k, out);
  else out.push([prefix, v]);
  return out;
}

function leafPaths(v, prefix, out) {
  if (Array.isArray(v)) v.forEach((x, i) => leafPaths(x, `${prefix}.${i}`, out));
  else if (isObj(v)) for (const k of Object.keys(v)) leafPaths(v[k], prefix ? `${prefix}.${k}` : k, out);
  else out.push(prefix);
  return out;
}

/* ---------- facts ---------- */
function makeFacts(facts) {
  return function fact(p) {
    const r = getPath(facts, p.split('.'));
    if (!r.found) fail(`unknown facts path: {{f:${p}}}`);
    const v = r.value;
    if (isObj(v) && typeof v.model === 'string' && typeof v.effort === 'string') return `${v.model} @ ${v.effort}`;
    if (v === null || typeof v === 'object') fail(`facts path is not a value or route: {{f:${p}}}`);
    return String(v);
  };
}

/* ---------- copy strings ---------- */
const ALLOWED_TAG = /^<\/?(em|strong|code)>$|^<br\s*\/?>$/;
const ENTITY = /^&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/;

function makeCopy(fact) {
  function resolveFacts(str, where) {
    return str.replace(/\{\{([^{}]*)\}\}/g, (m, inner) => {
      const mm = /^f:([A-Za-z0-9_.-]+)$/.exec(inner.trim());
      if (!mm) fail(`unknown placeholder ${m} in ${where}`);
      try { return escHtml(fact(mm[1])); } catch (e) { throw e instanceof BuildError ? new BuildError(`${e.message} in ${where}`) : e; }
    });
  }
  /* Inline HTML: allowed tags kept, entities kept, everything else escaped; stray "<tag>" is an error. */
  function rich(str, where) {
    if (typeof str !== 'string') fail(`${where}: expected a string`);
    const s = resolveFacts(str, where);
    if (s.includes('{{') || s.includes('}}')) fail(`leftover "{{" or "}}" in ${where}`);
    let out = '';
    const open = [];
    for (let i = 0; i < s.length;) {
      const c = s[i];
      if (c === '<') {
        const end = s.indexOf('>', i);
        const tag = end > -1 ? s.slice(i, end + 1) : '';
        if (!tag || !ALLOWED_TAG.test(tag)) fail(`disallowed markup ${JSON.stringify(s.slice(i, i + 20))} in ${where}`);
        const name = /^<\/?(\w+)/.exec(tag)[1];
        if (name !== 'br') {
          if (tag[1] === '/') {
            if (open.pop() !== name) fail(`unbalanced </${name}> in ${where}`);
          } else open.push(name);
        }
        out += tag.startsWith('<br') ? '<br>' : tag;
        i = end + 1;
      } else if (c === '&') {
        const m = ENTITY.exec(s.slice(i));
        if (m) { out += m[0]; i += m[0].length; } else { out += '&amp;'; i++; }
      } else if (c === '>') { out += '&gt;'; i++; } else if (c === '"') { out += '&quot;'; i++; } else { out += c; i++; }
    }
    if (open.length) fail(`unclosed <${open[open.length - 1]}> in ${where}`);
    return out;
  }
  function plain(str, where) {
    return rich(str, where).replace(/<br>/g, ' ').replace(/<\/?\w+>/g, '');
  }
  function caption(str, where) {
    const h = rich(str, where);
    const m = /^([^\s.<>]+\s?\d+\.)\s+/.exec(h);
    return m ? `<span class="fig-label">${m[1]}</span> ${h.slice(m[0].length)}` : h;
  }
  return { rich, plain, caption };
}

/* ---------- view data computed from facts + copy ---------- */
function buildView(content, facts, lang) {
  const rg = facts.riskGates;
  if (!isObj(rg) || !Object.keys(rg).length) fail('facts.riskGates must be a non-empty object');
  const c = (p) => {
    const r = getPath(content, p.split('.'));
    if (!r.found) fail(`missing content key ${p} (${lang})`);
    return r.value;
  };
  const cols = c('gates.cols');
  if (!Array.isArray(cols) || cols.length !== GATE_IDS.length) fail(`content gates.cols must list ${GATE_IDS.length} columns`);
  const ids = Object.keys(rg);
  if (!ids.includes(DEFAULT_RISK)) fail(`facts.riskGates has no "${DEFAULT_RISK}" entry`);
  const risks = ids.map((id, i) => {
    const g = rg[id];
    if (!Array.isArray(g.gates) || !g.gates.every((x) => GATE_IDS.includes(x))) fail(`facts.riskGates.${id}.gates: unknown gate id (known: ${GATE_IDS.join(', ')})`);
    const route = facts.claude && facts.claude[g.lead];
    if (!isObj(route) || !route.model || !route.effort) fail(`facts.riskGates.${id}.lead "${g.lead}" is not a facts.claude route`);
    return {
      id,
      level: i + 1,
      isDefault: id === DEFAULT_RISK,
      profile: String(g.leadProfile),
      lead: `${route.model} @ ${route.effort}`,
      gates: g.gates.join(' '),
      label: c(`arch.risks.${id}`),
      leadText: c(`arch.leadByRisk.${id}`),
      gateCaption: c(`arch.gateCaption.${id}`),
      gateText: c(`routing.gateText.${id}`),
      cells: GATE_IDS.map((gid, ci) => ({ id: gid, on: g.gates.includes(gid), fam: GATE_FAMILY[gid], label: cols[ci] }))
    };
  });
  const def = {};
  GATE_IDS.forEach((gid) => { def[gid] = rg[DEFAULT_RISK].gates.includes(gid); });
  const gateCols = GATE_IDS.map((gid, ci) => ({ id: gid, fam: GATE_FAMILY[gid], label: cols[ci] }));

  /* Viz B: one curve per Claude role to the Codex item with the same role (rows are equal height). */
  const cl = c('providers.claude');
  const cx = c('providers.codex');
  if (!Array.isArray(cl) || !Array.isArray(cx)) fail('content providers.claude / providers.codex must be arrays');
  const rows = Math.max(cl.length, cx.length);
  const links = [];
  cl.forEach((item, i) => {
    const j = cx.findIndex((x) => x.role === item.role);
    if (j < 0) { console.warn(`WARN providers.claude.${i}: no Codex item with role "${item.role}" (no link drawn)`); return; }
    const y1 = 50 + 100 * i;
    const y2 = 50 + 100 * j;
    links.push({ role: item.role, d: `M0 ${y1} C55 ${y1} 45 ${y2} 100 ${y2}` });
  });
  return { risks, def, gateCols, vb: { h: rows * 100, links }, isKo: lang === 'ko' };
}

/* ---------- assets ---------- */
/* head.js carries three marked blocks: the EN-only language redirect, the KO-only font switch and the
   project-only forwarder of old overview fragments.
   koTarget: the EN page's KO twin, written over the "ko/" string after the @ko-target marker.
   forward: null on every page but the project pages (the block is dropped), else the ids to forward, written
   over the [] after the @old-ids marker. */
const KO_TARGET = '/* @ko-target */"ko/"';
const OLD_IDS = '/* @old-ids */[]';
const FORWARD_PLACEHOLDER = '["__CC_SITE_FORWARD_IDS__"]';
function headScript(lang, koTarget, forward) {
  let js = read(path.join(REPO, 'src/js/head.js'));
  if (js.split(KO_TARGET).length !== 2) fail(`src/js/head.js: expected exactly one ${KO_TARGET} in the EN-only block`);
  if (js.split(OLD_IDS).length !== 2) fail(`src/js/head.js: expected exactly one ${OLD_IDS} in the project-only block`);
  js = js.replace(KO_TARGET, () => JSON.stringify(koTarget));
  js = js.replace(OLD_IDS, () => forward === null ? '[]' : FORWARD_PLACEHOLDER);
  const blocks = LANGS.map((l) => [`${l}-only`, lang === l]).concat([['project-only', forward !== null]]);
  for (const [b, keep] of blocks) {
    const re = new RegExp(`/\\* @${b} \\*/[\\s\\S]*?/\\* @end-${b} \\*/`);
    if (!re.test(js)) fail(`src/js/head.js: missing the /* @${b} */ ... /* @end-${b} */ block`);
    if (!keep) js = js.replace(re, '');
  }
  js = js.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  if (/<\/script/i.test(js)) fail('src/js/head.js must not contain "</script"');
  return js;
}

function siteUrl() {
  const u = process.env.SITE_URL === undefined || process.env.SITE_URL === '' ? PLACEHOLDER_URL : process.env.SITE_URL;
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?\/([A-Za-z0-9._~-]+\/)*$/.test(u)) fail(`SITE_URL must be an absolute http(s) URL ending in "/" (got ${JSON.stringify(u)})`);
  return u;
}

/* Every copy string in both files is validated (placeholders against facts.json, inline markup), whether or not
   a template renders it. _claims/_nonclaims hold ids and key patterns, not copy, but may still carry no placeholder. */
function validateCopy(content, files, copy) {
  for (const l of LANGS) {
    for (const [k, v] of leaves(content[l], '', [])) {
      if (typeof v !== 'string') continue;
      if (k.startsWith('_')) {
        if (/\{\{|\}\}/.test(v)) fail(`placeholder in ${files[l]} ${k}: ${JSON.stringify(v)}`);
      } else copy.rich(v, `${files[l]} ${k}`);
    }
  }
}

/* Per page and language: output path, hreflang suffixes, koTarget and the build variables, from the routes.
   KO pages sit one level deeper (ko/). Links between pages stay inside the page's language tree. */
function pageVars(pg, l, byId) {
  const depth = pg.route.split('/').filter(Boolean).length;
  const up = '../'.repeat(depth);
  const isEn = l === 'en';
  const rel = (id) => {
    const r = path.posix.relative(`/${pg.route}`, `/${byId[id].route}`);
    return r === '' ? './' : `${r}/`;
  };
  const other = isEn ? `${up}ko/${pg.route}` : `../${up}${pg.route}?lang=en`;
  return {
    out: `${isEn ? '' : 'ko/'}${pg.route}index.html`,
    href: { en: pg.route, ko: `ko/${pg.route}` },
    koTarget: `${up}ko/${pg.route}`,
    vars: {
      lang: l,
      root: isEn ? up : `../${up}`,
      otherLang: isEn ? 'ko' : 'en',
      otherHref: other,
      siteHref: rel('project'),
      orchHref: rel('overview'),
      homeHref: rel('overview'),
      workflowHref: rel('workflow'),
      guideHref: rel('guide'),
      docHref: rel('doc')
    }
  };
}

/* $nav: which page and which edition is current, for the shell (aria-current) */
function navView(id) {
  const inOrch = ORCH_PAGES.includes(id);
  const inDoc = DOC_PAGES.includes(id);
  return {
    isProject: id === 'project', isOverview: id === 'overview', isWorkflow: id === 'workflow', isGuide: id === 'guide', isDoc: id === 'doc',
    inOrch,
    orchCurrent: id === ORCH_PAGES[0] ? 'page' : inOrch ? 'true' : '',
    docCurrent: id === DOC_PAGES[0] ? 'page' : inDoc ? 'true' : ''
  };
}

/* Visit opening tags without interpreting comments or script/style bodies as markup. */
const HTML_SEGMENT = /<!--[\s\S]*?-->|(<(script|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/\2\s*>)|<[a-z][\w:-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
function htmlIds(html) {
  const ids = [];
  for (const [segment, opening] of html.matchAll(HTML_SEGMENT)) {
    if (segment.startsWith('<!--')) continue;
    for (const [, name, double, single, bare] of (opening ?? segment).matchAll(/\s([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      if (name.toLowerCase() === 'id') ids.push(decodeHTMLStrict(double ?? single ?? bare ?? ''));
    }
  }
  return ids;
}

/* ---------- isolated build ---------- */
function strings(value, copy, keyPrefix = '') {
  return Object.fromEntries(leaves(value, '', []).filter(([key, val]) =>
    !key.startsWith('_') && typeof val === 'string').map(([key, raw]) => [keyPrefix + key, {
    raw,
    rich: copy.rich(raw, key),
    plain: decodeHTMLStrict(copy.plain(raw, key)),
    caption: copy.caption(raw, key)
  }]));
}

function factValues(facts, fact) {
  const values = [];
  function visit(value, key) {
    if (isObj(value) && typeof value.model === 'string' && typeof value.effort === 'string') {
      values.push([key, fact(key)]);
    }
    if (value && typeof value === 'object') {
      for (const [part, child] of Object.entries(value)) {
        if (!part.includes('.')) visit(child, key ? key + '.' + part : part);
      }
    } else if (value !== null) {
      values.push([key, fact(key)]);
    }
  }
  visit(facts, '');
  return Object.fromEntries(values);
}

function prepare(opts, SITE) {
  const facts = readJson(opts.facts);
  const fact = makeFacts(facts);
  const copy = makeCopy(fact);
  const readCopy = (file) => readJson(path.join(opts.contentDir, file));
  const siteFiles = { en: 'site.en.json', ko: 'site.ko.json' };
  const shared = {};
  const siteUsed = { en: new Set(), ko: new Set() };
  for (const l of LANGS) {
    shared[l] = readCopy(siteFiles[l]);
    if (!isObj(shared[l].site)) fail(`content/site.${l}.json: expected a top-level "site" object`);
    const extra = Object.keys(shared[l]).filter((k) => !['site', '_claims', '_nonclaims'].includes(k));
    if (extra.length) fail(`content/site.${l}.json: top-level keys other than site, _claims, _nonclaims: ${extra.join(', ')}`);
  }
  const siteDiffs = [];
  compareShape(shared.en, shared.ko, '', siteDiffs);
  if (siteDiffs.length) fail(['content/site.en.json and content/site.ko.json differ in shape:', ...siteDiffs.slice(0, 40)].join('\n  '));
  validateCopy(shared, siteFiles, copy);

  const byId = Object.fromEntries(PAGES.map((pg) => [pg.id, pg]));
  const pages = {};
  const used = {};
  for (const pg of PAGES) {
    const content = Object.fromEntries(LANGS.map((l) => [l, readCopy(pg.content[l])]));
    const diffs = [];
    compareShape(content.en, content.ko, '', diffs);
    if (diffs.length) fail(`content/${pg.content.en} and content/${pg.content.ko} differ in shape:\n  ${diffs.slice(0, 40).join('\n  ')}`);
    for (const l of LANGS) if (Object.hasOwn(content[l], 'site')) fail(`${pg.content[l]}: the key "site" is reserved for the shared copy`);
    validateCopy(content, pg.content, copy);
    pages[pg.id] = {};
    used[pg.id] = {};
    for (const l of LANGS) {
      const paths = used[pg.id][l] = new Set();
      const vars = pageVars(pg, l, byId);
      const view = pg.view ? buildView(content[l], facts, l) : { isKo: l === 'ko' };
      view.nav = navView(pg.id);
      if (pg.view) {
        for (const key of ['arch.risks', 'arch.leadByRisk', 'arch.gateCaption', 'routing.gateText', 'gates.cols', 'providers.claude', 'providers.codex']) {
          leafPaths(getPath(content[l], key.split('.')).value, key, []).forEach((leaf) => paths.add(leaf));
        }
      }
      const pageCopy = { ...content[l], site: shared[l].site };
      pages[pg.id][l] = {
        out: vars.out,
        route: '/' + pg.route,
        urls: vars.vars,
        alternates: { en: SITE + vars.href.en, ko: SITE + vars.href.ko },
        headScript: headScript(l, vars.koTarget, pg.forwardFrom ? [] : null),
        copy: pageCopy,
        strings: strings(pageCopy, copy),
        view,
        // The view's textual fields come from validated copy. Generated and fact-backed fields use v().
        viewStrings: strings(pg.view ? {
          risks: view.risks.map(({ label, leadText, gateCaption, gateText, cells }) =>
            ({ label, leadText, gateCaption, gateText, cells: cells.map(({ label }) => ({ label })) })),
          gateCols: view.gateCols.map(({ label }) => ({ label }))
        } : {}, copy, '$'),
      };
    }
  }
  return { pages, used, siteUsed, shared, facts: factValues(facts, fact) };
}

function write(dir, rel, data) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function runNode(args, cwd, env) {
  const child = spawnSync(process.execPath, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
  if (child.error) fail(`${args[0]}: ${child.error.message}`);
  if (child.status !== 0) fail(`${path.basename(args[0])} exited ${child.status ?? child.signal}`);
}

function stageKit(stage) {
  const kit = path.join(REPO, 'kit');
  if (!fs.existsSync(path.join(kit, 'VENDOR.json'))) fail('paper-kit has not been vendored (kit/VENDOR.json is missing)');
  const stagedKit = path.join(stage, 'kit');
  withLock(kit, 'shared', () => {
    const manifest = readJson(path.join(kit, 'VENDOR.json'));
    for (const [file, expected] of Object.entries(manifest.files)) {
      if (!/^(?:paper-kit|assets|dist)\/(?:[\w.-]+\/)*[\w.-]+$/.test(file) ||
          file.split('/').some((part) => part === '.' || part === '..')) fail(`invalid vendored path ${file}`);
      const bytes = fs.readFileSync(path.join(kit, file));
      if (createHash('sha256').update(bytes).digest('hex') !== expected) fail(`vendored file does not match manifest: ${file}`);
      write(stagedKit, file, bytes);
    }
  });
  for (const name of koreanSourceFiles) {
    write(stagedKit, 'assets/fonts/' + name, fs.readFileSync(path.join(REPO, 'fonts/ko', name)));
  }
  const root = path.join(stagedKit, 'paper-kit');
  fs.cpSync(path.join(REPO, 'src'), path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(root, 'package.json'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  return root;
}

function stageUI(root, state) {
  // The shell schema requires the value even though the site renders its own linked notice.
  const fontNotice = state.pages.project.ko.strings['footer.fontCredit']?.plain;
  if (!fontNotice) fail('missing Korean footer.fontCredit for the shell');
  state.used.project.ko.add('footer.fontCredit');
  for (const lang of LANGS) {
    const ui = { fontNotice };
    const shared = state.pages.project[lang].strings;
    for (const [field, key] of Object.entries({
      site: 'brand', home: 'homeLabel', navigation: 'tocLabel',
      skip: 'skip', theme: 'theme', fontLicences: 'fontLicences'
    })) {
      const leaf = 'site.' + key;
      if (!shared[leaf]) fail(`missing content key ${leaf} (${lang})`);
      ui[field] = shared[leaf].plain;
      state.siteUsed[lang].add(leaf);
    }
    for (const pg of PAGES) {
      const page = state.pages[pg.id][lang].strings;
      if (page['meta.skip']?.plain !== ui.skip || page['meta.brand']?.plain !== ui.site) {
        fail(`${pg.content[lang]}: meta.skip and meta.brand must match the shared shell`);
      }
      state.used[pg.id][lang].add('meta.skip');
      state.used[pg.id][lang].add('meta.brand');
    }
    write(root, `content/ui.${lang}.json`, JSON.stringify(ui));
  }
}

function renderAstro(stage, out, state, SITE) {
  const root = stageKit(stage);
  stageUI(root, state);
  const access = path.join(stage, 'copy-access.jsonl');
  const data = path.join(stage, 'copy.json');
  write(stage, 'copy.json', JSON.stringify({ pages: state.pages, facts: state.facts }));
  write(stage, 'copy-access.jsonl', '');
  const publicDir = path.join(root, 'public');
  fs.mkdirSync(publicDir);
  const env = {
    ...process.env, SITE_URL: SITE, ASTRO_TELEMETRY_DISABLED: '1',
    PAPER_KIT_OUT: out, PAPER_KIT_ASSET_DIR: publicDir, CC_SITE_COPY: data, CC_SITE_ACCESS: access
  };
  runNode(['scripts/stage-fonts.mjs'], root, env);
  const fonts = path.join(publicDir, 'fonts');
  fs.mkdirSync(path.join(fonts, 'ko'));
  for (const name of ['SCDream4.otf', 'SCDream6.otf', 'LICENSE-S-Core-Dream.png']) {
    fs.renameSync(path.join(fonts, name), path.join(fonts, 'ko', name));
  }
  fs.copyFileSync(path.join(fonts, 'LICENSE-S-Core-Dream.txt'), path.join(fonts, 'ko', 'LICENSE-S-Core-Dream.txt'));
  fs.rmSync(path.join(fonts, 'SHA256SUMS'));
  fs.copyFileSync(path.join(REPO, 'fonts/ko/SHA256SUMS'), path.join(fonts, 'ko', 'SHA256SUMS'));
  write(publicDir, 'assets/ko-font.css', fs.readFileSync(path.join(REPO, 'src/css/ko-font.css')));
  write(publicDir, 'assets/site.css', read(path.join(REPO, 'src/css/site.css')));
  const js = ['language.js', 'viz.js', 'loop.js'].map((f) => read(path.join(REPO, 'src/js', f))).join('\n');
  write(publicDir, 'assets/site.js', js);
  for (const name of fs.readdirSync(path.join(REPO, 'src/static'))) {
    fs.copyFileSync(path.join(REPO, 'src/static', name), path.join(publicDir, name));
  }
  fs.copyFileSync(path.join(REPO, 'scripts/astro.config.mjs'), path.join(root, 'astro.config.mjs'));
  runNode([path.join(root, 'node_modules/.bin/astro'), 'build', '--root', root], root, env);
  for (const line of read(access).split('\n').filter(Boolean)) {
    const [page, lang, key] = JSON.parse(line);
    if (key.startsWith('site.')) state.siteUsed[lang].add(key);
    else state.used[page][lang].add(key);
  }
}

function emitRedirects(out, state, SITE) {
  for (const r of REDIRECTS) {
    if (!/^(\.\.\/)+[a-z0-9-]+(\/[a-z0-9-]+)*\/$/.test(r.target)) fail(`redirect ${r.out}: target ${JSON.stringify(r.target)} is not a relative directory URL`);
    const { strings: values } = state.pages.project[r.lang];
    const html = REDIRECT_TEMPLATE.replace(/\{\{([^}]+)\}\}/g, (_, token) => {
      if (token === 'lang' || token === 'target') return r[token];
      const [kind, key] = token.split(':');
      const item = values[key];
      if (!item) fail(`redirect page ${r.out}: missing content key ${key} (${r.lang})`);
      state.used.project[r.lang].add(key);
      return kind === 'a' ? escHtml(item.plain) : item.rich;
    });
    if (html.includes(SITE)) fail(`${r.out}: a redirect page must not contain SITE_URL`);
    write(out, r.out, html);
  }
}

function checkUsage(state) {
  for (const pg of PAGES) {
    for (const lang of LANGS) {
      const unread = leafPaths(state.pages[pg.id][lang].copy, '', []).filter((key) =>
        !key.startsWith('_') && !key.startsWith('site.') && !pg.unusedOk.includes(key) && !state.used[pg.id][lang].has(key));
      if (unread.length) fail(`${pg.content[lang]}: copy keys the template never uses: ${unread.join(', ')}`);
    }
  }
  for (const lang of LANGS) {
    const unread = leafPaths(state.shared[lang].site, 'site', []).filter((key) => !state.siteUsed[lang].has(key));
    if (unread.length) fail(`site.${lang}.json: copy keys no page renders: ${unread.join(', ')}`);
  }
}

function outputFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const rel = path.relative(dir, path.join(entry.parentPath, entry.name));
    if (entry.isFile()) files.push(rel);
    else if (!entry.isDirectory()) fail(`unsupported entry in output: ${rel}`);
  }
  return files.sort();
}

const fixedImportPrefix = { slash: false, empty: false };
const moduleSpecifierStart = /^(?:\.\.?\/|[a-z][a-z\d+.-]*:)/i;

function concatImportPrefix(parts) {
  const pending = [...parts].reverse();
  let slash = false;
  while (pending.length) {
    const part = pending.pop();
    if (part.type === 'BinaryExpression' && part.operator === '+') {
      pending.push(part.right, part.left);
      continue;
    }
    const prefix = importPrefix(part);
    slash ||= prefix.slash;
    if (!prefix.empty) return { slash, empty: false };
  }
  return { slash, empty: true };
}

function importCondition(node) {
  switch (node.type) {
    case 'Literal':
      return node.regex ? { truthy: true, nullish: false } : { truthy: Boolean(node.value), nullish: node.value === null };
    case 'TemplateLiteral': {
      const { cooked } = node.quasis[0].value;
      if (node.expressions.length === 0 && cooked !== null) return { truthy: Boolean(cooked), nullish: false };
      return undefined;
    }
    case 'ArrayExpression':
    case 'ObjectExpression':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ClassExpression':
      return { truthy: true, nullish: false };
    default:
      return undefined;
  }
}

function pushImportBranches(pending, node) {
  if (node.type === 'ConditionalExpression') {
    const known = importCondition(node.test);
    if (!known) pending.push(node.alternate, node.consequent);
    else pending.push(known.truthy ? node.consequent : node.alternate);
  } else {
    const known = importCondition(node.left);
    if (!known) pending.push(node.right, node.left);
    else {
      const useRight = node.operator === '??' ? known.nullish : node.operator === '&&' ? known.truthy : !known.truthy;
      pending.push(useRight ? node.right : node.left);
    }
  }
}

function eitherImportPrefix(node) {
  const pending = [node];
  let slash = false;
  let empty = false;
  while (pending.length) {
    const part = pending.pop();
    if (part.type === 'LogicalExpression' || part.type === 'ConditionalExpression') {
      pushImportBranches(pending, part);
    } else {
      const prefix = importPrefix(part);
      slash ||= prefix.slash;
      empty ||= prefix.empty;
      if (slash && empty) break;
    }
  }
  return { slash, empty };
}

function importPrefix(node) {
  switch (node.type) {
    case 'Literal':
      if (typeof node.value === 'string') return { slash: node.value.startsWith('/'), empty: node.value === '' };
      return { slash: Boolean(node.regex), empty: false };
    case 'TemplateElement': {
      const { cooked } = node.value;
      return { slash: cooked === null || cooked.startsWith('/'), empty: cooked === null || cooked === '' };
    }
    case 'TemplateLiteral':
      return concatImportPrefix(node.quasis.flatMap((quasi, i) => i < node.expressions.length
        ? [quasi, node.expressions[i]] : [quasi]));
    case 'BinaryExpression':
      return node.operator === '+' ? concatImportPrefix([node.left, node.right]) : fixedImportPrefix;
    case 'LogicalExpression':
    case 'ConditionalExpression':
      return eitherImportPrefix(node);
    case 'SequenceExpression':
      return importPrefix(node.expressions.at(-1));
    case 'AwaitExpression':
      return importPrefix(node.argument);
    case 'AssignmentExpression':
      return ['=', '||=', '&&=', '??='].includes(node.operator) ? importPrefix(node.right) : fixedImportPrefix;
    case 'ArrayExpression':
      return { slash: node.elements.some((element) => element &&
          importPrefix(element.type === 'SpreadElement' ? element.argument : element).slash),
        empty: true };
    case 'MemberExpression':
    case 'CallExpression':
    case 'TaggedTemplateExpression':
    case 'ChainExpression': {
      let root = node;
      while (['MemberExpression', 'CallExpression', 'TaggedTemplateExpression', 'ChainExpression'].includes(root.type)) {
        root = root.object ?? root.callee ?? root.tag ?? root.expression;
      }
      return importPrefix(root).slash ? { slash: true, empty: true } : fixedImportPrefix;
    }
    default:
      return fixedImportPrefix;
  }
}

function relativeStart(node) {
  const pending = [node];
  while (pending.length) {
    const part = pending.pop();
    switch (part.type) {
      case 'Literal':
        if (typeof part.value !== 'string' || !moduleSpecifierStart.test(part.value)) return false;
        break;
      case 'TemplateLiteral': {
        const { cooked } = part.quasis[0].value;
        if (cooked === '' && part.expressions.length) pending.push(part.expressions[0]);
        else if (cooked === null || !moduleSpecifierStart.test(cooked)) return false;
        break;
      }
      case 'BinaryExpression':
        if (part.operator !== '+') return false;
        pending.push(part.left);
        break;
      case 'ConditionalExpression':
      case 'LogicalExpression':
        pushImportBranches(pending, part);
        break;
      case 'SequenceExpression':
        pending.push(part.expressions.at(-1));
        break;
      case 'AwaitExpression':
        pending.push(part.argument);
        break;
      case 'AssignmentExpression':
        if (part.operator !== '=') return false;
        pending.push(part.right);
        break;
      default:
        return false;
    }
  }
  return true;
}

function dynamicImportSources(text) {
  const sources = new Map();
  let program;
  try {
    program = parseAst(text);
  } catch {
    return sources;
  }
  const pending = [program];
  while (pending.length) {
    const node = pending.pop();
    if (node.type === 'ImportExpression') sources.set(node.start, node.source);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type) pending.push(child);
      } else if (value?.type) pending.push(value);
    }
  }
  return sources;
}

function rootRelativeDynamicImport(source, file, snippet) {
  try {
    if (source) return importPrefix(source).slash;
  } catch {
    // Analysis failures use the same diagnostic as a missing parsed argument.
  }
  fail(`${file}: cannot analyze dynamic import: ${snippet}`);
}

/* Apply the same URL walk twice, first to rewrite and then to reject any remaining root reference.
   Raw script/style contents and quoted tag attributes are visited in their respective contexts. */
function assetReferences(source, file, rewrite) {
  const visit = (value) => {
    if (!value.startsWith('/')) return value;
    if (!rewrite || value.startsWith('//')) fail(`${file}: root-relative URL remains: ${value}`);
    const end = value.search(/[?#]/);
    const pathname = end < 0 ? value : value.slice(0, end);
    const relative = path.posix.relative('/' + path.posix.dirname(file), pathname);
    const local = /^[^/]*:/.test(relative) ? './' + relative : relative || '.';
    return local + (pathname.endsWith('/') ? '/' : '') + (end < 0 ? '' : value.slice(end));
  };
  const css = (text) => text.replace(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^"'\s)]*))\s*\)/gi,
    (whole, double, single, plain) => {
      const value = double ?? single ?? plain;
      const decoded = value.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi,
        (_, hex, char) => hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char);
      const rel = visit(decoded);
      return rel === decoded ? whole : `url("${rel.replaceAll('"', '%22')}")`;
    });
  const js = (text) => {
    const edits = [];
    // Rollup's offsets exclude a leading byte-order mark.
    const astOffset = text.startsWith('\uFEFF') ? 1 : 0;
    let importSources;
    for (const entry of parseModules(text, file)[0]) {
      const value = entry.specifier;
      if (entry.type === 'dynamic' && (value === undefined || entry.glob)) {
        const snippet = text.slice(entry.start, entry.end).replace(/^[\s(]+/, '');
        importSources ??= dynamicImportSources(text);
        // The import token identifies this call even when its argument contains another import.
        const source = importSources.get(entry.importStart - astOffset);
        const matched = source && source.start >= entry.start - astOffset && source.end <= entry.end - astOffset
          ? source : undefined;
        if (rootRelativeDynamicImport(matched, file, snippet)) fail(`${file}: root-relative dynamic import built at runtime: ${snippet}`);
        if (entry.glob && value?.startsWith('*')) {
          if (!relativeStart(matched)) fail(`${file}: bare module specifier: ${value}`);
          continue;
        }
      }
      if (value === undefined) continue;
      let url = visit(value);
      if (url !== value) {
        // The lexer can also decode an escaped leading slash in a template glob.
        if (entry.glob) fail(`${file}: root-relative module template: ${value}`);
        if (!/^\.\.?\//.test(url)) url = './' + url;
        const dynamic = entry.type === 'dynamic';
        edits.push([entry.start - (dynamic ? 0 : 1), entry.end + (dynamic ? 0 : 1),
          JSON.stringify(url).replaceAll('<', '\\u003c')]);
      } else if (!moduleSpecifierStart.test(url)) {
        fail(`${file}: bare module specifier: ${value}`);
      }
    }
    for (const [start, end, value] of edits.reverse()) text = text.slice(0, start) + value + text.slice(end);
    return text.replace(/(\bnew\s+URL\s*\(\s*)(["'])(\/[^"'\r\n]*)\2/g,
      (_, prefix, quote, value) => prefix + quote + visit(value) + quote);
  };
  const htmlTag = (tag) => tag.replace(/(\s)(href|src|srcset|data-src|data-twin|content|poster|action|style)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (whole, space, attr, eq, double, single, plain) => {
      const value = decodeHTMLAttribute(double ?? single ?? plain).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
      const name = attr.toLowerCase();
      let rel;
      if (name === 'style') rel = css(value);
      else if (name === 'content') rel = value.startsWith('/') ? visit(value) : value.replace(/(\burl\s*=\s*)(\/\S+)/i, (_, prefix, url) => prefix + visit(url));
      else if (name === 'srcset') rel = value.replace(/((?:^|,)\s*)(data:[^,\s]*,[^\s]+|\/[^\s,]+)/gi, (_, prefix, url) => prefix + visit(url));
      else rel = visit(value);
      return rel === value ? whole : `${space}${attr}${eq}"${escHtml(rel)}"`;
    });
  if (file.endsWith('.css')) return css(source);
  if (/\.[cm]?js$/.test(file)) return js(source);
  return source.replace(HTML_SEGMENT,
    (whole, open, type, body, close) => {
      if (whole.startsWith('<!--')) return whole;
      if (!open) return htmlTag(whole);
      return htmlTag(open) + (type.toLowerCase() === 'style' ? css(body) : js(body)) + close;
    });
}

async function minifyInlineScripts(html, file) {
  const parts = [];
  let end = 0;
  for (const [index, match] of [...html.matchAll(HTML_SEGMENT)].entries()) {
    const [tag, open, type, body, close] = match;
    if (type?.toLowerCase() !== 'script' || /\ssrc\s*=/i.test(open)) continue;
    const { code } = await transformWithEsbuild(body, `${file}-inline-${index}.js`, { minify: true });
    parts.push(html.slice(end, match.index), open, code.trim(), close);
    end = match.index + tag.length;
  }
  parts.push(html.slice(end));
  return parts.join('');
}

async function postprocess(out, pages, SITE) {
  await initModuleLexer;
  const legacy = readJson(path.join(REPO, 'content/legacy-fragments.json'));
  if (!Array.isArray(legacy) || legacy.length !== 43 || legacy.some((id) => typeof id !== 'string' || !id) ||
      new Set(legacy).size !== legacy.length) fail('invalid frozen legacy fragment list');
  const ids = {};
  for (const pg of PAGES) {
    ids[pg.id] = {};
    for (const l of LANGS) {
      const file = pages[pg.id][l].out;
      const html = read(path.join(out, file));
      const list = htmlIds(html);
      const set = new Set(list);
      if (list.length !== set.size) fail(`${file}: duplicate id: ${list.find((id, i) => list.indexOf(id) !== i)}`);
      ids[pg.id][l] = set;
    }
  }
  for (const pg of PAGES) {
    for (const l of LANGS) {
      const { out: file, strings } = pages[pg.id][l];
      let html = read(path.join(out, file));
      // SiteHeader owns the twin link. Add the original no-JS name using the same copy as its runtime label.
      const languageLink = /(<a\b[^>]*\bdata-pk="lang-link"[^>]*>)[^<]+(<\/a>)/g;
      if ([...html.matchAll(languageLink)].length !== 1) fail(`${file}: expected one kit language link`);
      html = html.replace(languageLink, (_, open, close) =>
        `${open}<span>${escHtml(strings['meta.otherLangName'].plain)}</span><span class="vh" lang="en"> (${escHtml(strings['meta.otherLangLabel'].plain)})</span>${close}`);
      if (pg.forwardFrom) {
        const own = ids[pg.id][l];
        const target = ids[pg.forwardFrom][l];
        for (const id of legacy) {
          if (!target.has(id)) fail(`${file}: missing legacy fragment target #${id}`);
          if (own.has(id)) fail(`${file}: legacy fragment #${id} collides with a project id`);
        }
        const forward = [...new Set([...legacy, ...[...target].filter((id) => !own.has(id))])];
        if (html.split(FORWARD_PLACEHOLDER).length !== 2) fail(`${file}: missing or repeated forward list placeholder`);
        html = html.replace(FORWARD_PLACEHOLDER, () => JSON.stringify(forward).replaceAll('<', '\\u003c'));
      }
      if (html.split(SITE).length !== 3) fail(`${file}: expected SITE_URL exactly twice (hreflang pair)`);
      if (l === 'en' && /SCDream|\.otf\b/.test(html)) fail(`the EN page ${file} must not reference Korean font files`);
      if (/\{\{/.test(html)) fail(`leftover "{{" in ${file}`);
      write(out, file, html);
    }
  }
  for (const file of outputFiles(out).filter((f) => /\.(?:html|css|[cm]?js)$/.test(f))) {
    const source = read(path.join(out, file));
    const compact = file.endsWith('.html') ? await minifyInlineScripts(source, file) : source;
    const rewritten = assetReferences(compact, file, true);
    assetReferences(rewritten, file, false);
    if (rewritten !== source) write(out, file, rewritten);
  }
}

async function build(opts, stage) {
  const SITE = siteUrl();
  const state = prepare(opts, SITE);
  const out = path.join(stage, 'output');
  renderAstro(stage, out, state, SITE);
  emitRedirects(out, state, SITE);
  checkUsage(state);
  for (const asset of ['assets/site.css', 'assets/site.js']) {
    const { code } = await transformWithEsbuild(read(path.join(out, asset)), asset, { minify: true });
    write(out, asset, code);
  }
  await postprocess(out, state.pages, SITE);
  fs.rmSync(path.join(out, '.paper-kit-output'), { force: true });
  write(out, '.nojekyll', '');
  write(out, MARKER, MARKER_TEXT);
  return { out, SITE };
}
/* realpath of the nearest existing ancestor, plus the segments that do not exist yet */
function realish(p) {
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const up = path.dirname(cur);
      if (up === cur) throw e;
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}
const within = (child, dir) => child === dir || child.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/* Check the canonical path before creating parent directories or a lock file. */
function checkDestination(out) {
  const repo = fs.realpathSync(REPO);
  const home = (() => { try { return fs.realpathSync(os.homedir()); } catch (e) { return path.resolve(os.homedir()); } })();
  const why =
    out === path.parse(out).root ? 'it is the filesystem root'
    : out === home ? 'it is the home directory'
    : within(repo, out) ? 'it is the repository or one of its ancestors'
    : within(out, path.join(repo, '.git')) ? 'it is inside .git'
    : SOURCE_DIRS.some((d) => within(out, path.join(repo, d))) ? `it is inside a source directory (${SOURCE_DIRS.join(', ')})`
    : null;
  if (why) fail(`refusing --out ${out}: ${why}`);
}

function fileText(file) {
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return fs.readFileSync(file, 'utf8');
}

/* Read the destination only while holding its lock. Return true for marked, non-empty output. */
function checkOut(out) {
  const st = fs.lstatSync(out, { throwIfNoEntry: false });
  if (!st) return false;
  if (st.isSymbolicLink()) fail(`refusing --out ${out}: it is a symbolic link`);
  if (!st.isDirectory()) fail(`refusing --out ${out}: it exists and is not a directory`);
  if (!fs.readdirSync(out).length) return false;
  if (fileText(path.join(out, MARKER)) !== MARKER_TEXT) fail(`refusing --out ${out}: it exists, is not empty and has no ${MARKER} marker, so it is not a previous build output (nothing was deleted; remove it yourself or choose another directory)`);
  return true;
}

const previousPath = (out) => path.join(path.dirname(out), `.${path.basename(out)}.cc-site-previous`);
const exists = (file) => !!fs.lstatSync(file, { throwIfNoEntry: false });
// Binding to the canonical path keeps the record useful without storing a local absolute path.
const ownerText = (out) => createHash('sha256').update(out).digest('hex') + '\n';

function restorePrevious(out) {
  const hasBuild = checkOut(out);
  const previous = previousPath(out);
  const previousStat = fs.lstatSync(previous, { throwIfNoEntry: false });
  const owner = path.join(out, PREVIOUS_OWNER);
  const hasOwner = exists(owner);
  if (previousStat && (!previousStat.isDirectory() ||
    fileText(path.join(previous, MARKER)) !== MARKER_TEXT ||
    fileText(path.join(previous, PREVIOUS_OWNER)) !== ownerText(out))) {
    fail(`refusing --out ${out}: ${previous} is not an owned backup for this output (nothing was deleted)`);
  }
  if (hasOwner && fileText(owner) !== ownerText(out)) fail(`refusing --out ${out}: invalid backup owner record`);
  if (previousStat) {
    if (hasBuild) fs.rmSync(previous, { recursive: true });
    else {
      fs.renameSync(previous, out);
      fs.unlinkSync(owner);
    }
  }
  // A process can stop after adding the record but before moving its output aside.
  if (hasOwner) fs.unlinkSync(owner);
  return hasBuild || Boolean(previousStat);
}

function publish(built, out) {
  const parent = path.dirname(out);
  const temp = fs.mkdtempSync(path.join(parent, `.${path.basename(out)}.tmp-`));
  try {
    fs.cpSync(built, temp, { recursive: true });
    withLock(out, 'exclusive', () => {
      const previous = previousPath(out);
      const saved = restorePrevious(out);
      if (saved) {
        const record = path.join(temp, PREVIOUS_OWNER);
        fs.writeFileSync(record, ownerText(out), { flag: 'wx' });
        const owner = path.join(out, PREVIOUS_OWNER);
        fs.renameSync(record, owner);
        try {
          fs.renameSync(out, previous);
        } catch (error) {
          fs.unlinkSync(owner);
          throw error;
        }
      }
      try {
        fs.renameSync(temp, out);
      } catch (error) {
        restorePrevious(out);
        throw error;
      }
      if (saved) restorePrevious(out);
    });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function compare(actual, expected) {
  const left = new Set(outputFiles(actual));
  const right = new Set(outputFiles(expected));
  const problems = [];
  for (const file of [...new Set([...left, ...right])].sort()) {
    if (!left.has(file)) problems.push(`missing: ${file}`);
    else if (!right.has(file)) problems.push(`extra: ${file}`);
    else if (!fs.readFileSync(path.join(actual, file)).equals(fs.readFileSync(path.join(expected, file)))) {
      problems.push(`different: ${file}`);
    }
  }
  if (problems.length) fail(`compare: FAIL\n${problems.join('\n')}`);
  console.log(`compare: PASS (${left.size} files)`);
}

async function main() {
  let stage;
  function cleanup() {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { cleanup(); process.exit(1); });
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.compare) {
      opts.out = path.join(realish(path.dirname(opts.out)), path.basename(opts.out));
      checkDestination(opts.out);
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      withLock(opts.out, 'exclusive', () => restorePrevious(opts.out));
    }
    stage = fs.mkdtempSync(path.join('/tmp', 'cc-site-'));
    const expected = path.join(stage, 'compare');
    if (opts.compare) {
      const reference = realish(opts.compare);
      withLock(reference, 'exclusive', () => {
        if (!exists(reference) || exists(path.join(reference, PREVIOUS_OWNER))) restorePrevious(reference);
        // Compare may also read a copied output without a build marker.
        outputFiles(reference);
        fs.cpSync(reference, expected, { recursive: true, dereference: true });
      });
    }
    const { out, SITE } = await build(opts, stage);
    if (opts.compare) compare(out, expected);
    else {
      publish(out, opts.out);
      console.log(`build: OK -> ${path.relative(process.cwd(), opts.out) || opts.out}  (SITE_URL ${SITE}${SITE === PLACEHOLDER_URL ? ', placeholder' : ''})`);
      for (const file of outputFiles(out).filter((f) => /\.(?:html|css|[cm]?js)$/.test(f))) {
        const bytes = fs.readFileSync(path.join(out, file));
        console.log(`  ${file.padEnd(32)} ${String(bytes.length).padStart(7)} B  gz ${String(gz(bytes)).padStart(6)} B`);
      }
    }
  } catch (error) {
    console.error(`build: FAILED: ${error.message}`);
    process.exitCode = 1;
  } finally {
    cleanup();
  }
}

main();
