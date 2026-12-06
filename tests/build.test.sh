#!/usr/bin/env bash
# Tests for scripts/build.mjs. Run from anywhere: bash tests/build.test.sh
# Each case copies the production build inputs into a fresh throwaway repository, applies one
# synthetic edit to the copy and builds it into a temp directory. Names inherited from Object.prototype
# (toString, constructor) must be treated as unknown, never resolved. Nothing here touches the real dist/.
set -u
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d "${TMPDIR:-/tmp}/build-test.XXXXXX")" || { echo "cannot create temp dir" >&2; exit 2; }
trap 'rm -rf "$W"' EXIT
pass=0 fail=0 n=0
ok()  { pass=$((pass + 1)); echo "ok   - $1"; }
bad() { fail=$((fail + 1)); echo "FAIL - $1"; [ -n "${2:-}" ] && sed 's/^/       /' "$2" | head -20; }

# fresh: new copy of the build inputs in $R
fresh() {
  n=$((n + 1)); R="$W/repo$n"
  mkdir -p "$R" && (cd "$ROOT" && cp -R src scripts content kit fonts facts.json package.json "$R/") && ln -s "$ROOT/node_modules" "$R/node_modules" || { echo "cannot copy build inputs" >&2; exit 2; }
}
# json FILE JS: edit a JSON file of the copy; JS sees the parsed file as j
json() {
  node -e 'const fs = require("fs"); const f = process.argv[1]; const j = JSON.parse(fs.readFileSync(f, "utf8"));
    new Function("j", process.argv[2])(j); fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");' "$R/$1" "$2" \
    || { echo "cannot edit $1" >&2; exit 2; }
}
# tpl TEXT: insert markup into the copied overview component.
tpl() {
  node -e 'const fs = require("node:fs"); const file = process.argv[1]; const src = fs.readFileSync(file, "utf8");
    const close = "</PageShell>"; if (!src.includes(close)) process.exit(1);
    fs.writeFileSync(file, src.replace(close, () => process.argv[2] + "\n" + close));' \
    "$R/src/components/pages/Overview.astro" "$1" || { echo "cannot edit Overview.astro" >&2; exit 2; }
}
# run: expected-exit, name, expected-output-fragment, build arguments...
run() {
  local want="$1" name="$2" frag="$3"; shift 3
  (cd "$R" && env -u SITE_URL node scripts/build.mjs "$@") >"$W/out" 2>&1; local got=$?
  if [ "$got" -ne "$want" ]; then bad "$name: exit $got, want $want" "$W/out"
  elif ! grep -qF -- "$frag" "$W/out"; then bad "$name: missing '$frag'" "$W/out"
  else ok "$name (exit $got)"; fi
}

fresh
PAPER_KIT_BASE=/external-prefix run 0 "b0 unmodified copy builds with an inherited kit base" "build: OK" --out "$W/dist$n"
if python3 - "$W/dist$n" "$R" <<'PY_OUTPUT'
import re
import sys
import json
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

out, repo = map(Path, sys.argv[1:])

assert (out / "assets/ko-font.css").read_bytes() == (repo / "src/css/ko-font.css").read_bytes()
assert sorted(str(p.relative_to(out)) for p in (out / "fonts").rglob("*.otf")) == [
    "fonts/ko/SCDream4.otf", "fonts/ko/SCDream6.otf"
]
for name in ("SCDream4.otf", "SCDream6.otf", "SHA256SUMS", "LICENSE-S-Core-Dream.txt"):
    assert (out / "fonts/ko" / name).read_bytes() == (repo / "fonts/ko" / name).read_bytes()
assert (out / "fonts/ko/LICENSE-S-Core-Dream.png").read_bytes() == (
    repo / "kit/assets/fonts/LICENSE-S-Core-Dream.png"
).read_bytes()
assert (out / "fonts/LICENSE-S-Core-Dream.txt").read_bytes() == (repo / "fonts/ko/LICENSE-S-Core-Dream.txt").read_bytes()

class Shell(HTMLParser):
    def __init__(self):
        super().__init__()
        self.footer = False
        self.credit = 0
        self.theme = []
        self.licences = []
        self.wrap = False
        self.geist_preloads = []

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        classes = attrs.get("class", "").split()
        self.wrap |= "wrap" in classes
        if tag == "link" and attrs.get("rel") == "preload" and "Geist" in attrs.get("href", ""):
            self.geist_preloads.append(attrs["href"])
        if tag == "footer":
            self.footer = True
        if self.footer and "foot-credit" in classes:
            self.credit += 1
        assert not (self.footer and tag == "p" and attrs.get("lang") == "ko")
        if attrs.get("data-pk") == "theme-toggle":
            self.theme.append(attrs)
        if self.footer and tag == "a" and any(
            attrs.get("href", "").endswith(name) for name in ("LICENSE-S-Core-Dream.txt", "OFL-Geist.txt")
        ):
            self.licences.append(attrs["href"])

    def handle_endtag(self, tag):
        if tag == "footer":
            self.footer = False

for lang in ("en", "ko"):
    for route, copy_name in (("", "project"), ("cc-orch", ""), ("cc-orch/workflow", "workflow"),
                             ("cc-orch/guide", "guide"), ("cc-doc", "doc")):
        page = out / ("ko" if lang == "ko" else "") / route / "index.html"
        html = page.read_text()
        shell = Shell()
        shell.feed(html)
        assert not shell.wrap, page
        assert not shell.geist_preloads, (page, shell.geist_preloads)
        scripts = re.findall(r'<script\b(?![^>]*\ssrc\s*=)[^>]*>(.*?)</script>', html, re.S)
        assert any("cc-geistfont" in script for script in scripts), page
        assert all(len(script.strip().splitlines()) == 1 for script in scripts), page
        assert shell.credit == (lang == "ko"), page
        assert len(shell.theme) == 1 and "aria-label" not in shell.theme[0], page
        assert shell.theme[0].get("aria-pressed") == "false", page
        meta = json.loads((repo / "content" / f"{copy_name + '.' if copy_name else ''}{lang}.json").read_text())["meta"]
        lang_link = re.search(r'<a\b[^>]*data-pk="lang-link"[^>]*><span>([^<]+)</span>'
                              r'<span class="vh" lang="en"> \(([^<]+)\)</span></a>', html)
        assert lang_link and tuple(map(unescape, lang_link.groups())) == (
            meta["otherLangName"], meta["otherLangLabel"]), f"{page}: missing static language link name"
        assert ("assets/ko-font.css" in html) == (lang == "ko"), page
        assert ('400 1em "SCDream"' in html) == (lang == "ko"), page
        assert ('700 1em "SCDream"' in html) == (lang == "ko"), page
        assert ("cc-kofont" in html) == (lang == "ko"), page
        assert "ppk-kofont" not in html and "/external-prefix/" not in html, page
        assert not re.search(r'@font-face[^}]+\.otf', html), page
        assert len(shell.licences) == 2, page
        for href in shell.licences:
            local = urlsplit(href)
            assert not local.netloc and not local.path.startswith("/"), href
            assert (page.parent / local.path).is_file(), href

for lang in ("", "ko"):
    for route in ("guide", "workflow"):
        page = out / lang / route / "index.html"
        scripts = re.findall(r'<script\b(?![^>]*\ssrc\s*=)[^>]*>(.*?)</script>', page.read_text(), re.S)
        assert len(scripts) == 1 and len(scripts[0].strip().splitlines()) == 1, page

js = (out / "assets/site.js").read_text()
assert "MutationObserver" in js and "color-scheme" in js and "data-theme" in js
assert not re.search(r"theme\.setAttribute\(['\"]aria-label", (repo / "src/js/language.js").read_text())
css = (out / "assets/site.css").read_text()
assert "var(--font-ko)" in css and "Korean Fallback" not in css
assert not re.search(r"\d+ch\b", css), "font-dependent widths can shift at the Geist switch"

def font_faces(family):
    return [
        face for face in re.findall(r"@font-face\s*\{([^}]*)}", css)
        if re.search(r"font-family:\s*['\"]?" + re.escape(family) + r"['\"]?;", face)
    ]

sans_faces = font_faces("Geist Fallback")
assert len(sans_faces) == 2, "Geist needs separate regular and bold fallback faces"
for weight, adjust in (("100 599", "104.74%"), ("600 1000", "103.67%")):
    matches = [face for face in sans_faces if re.search(r"font-weight:\s*" + weight + r"\s*;", face)]
    assert len(matches) == 1, weight
    assert "local(" in matches[0] and "url(" not in matches[0]
    assert re.search(r"size-adjust:\s*" + re.escape(adjust), matches[0]), weight
mono_faces = font_faces("Geist Mono Fallback")
assert len(mono_faces) == 1 and "local(" in mono_faces[0] and "url(" not in mono_faces[0]
assert re.search(r"size-adjust:\s*99\.98%", mono_faces[0])
mobile_tabs = re.search(r"@media\s*\(max-width:\s*479px\)\s*\{\s*((?:nav)?\.sn-pages ul)\s*\{([^}]+)\}", css)
assert mobile_tabs and all(re.search(rule, mobile_tabs[2]) for rule in (
    r"gap:\s*var\(--s1\)", r"padding-inline:\s*6px", r"scroll-padding-inline:\s*6px"
)), "mobile tabs need a tighter gap and focus-ring clearance"

# These two descendant/attribute selectors have no IDs or pseudo-classes.
def tab_specificity(selector):
    classes_or_attrs = re.findall(r"\.[\w-]+|\[[^\]]+\]", selector)
    types = re.findall(r"(?:^|\s)[a-z][\w-]*", selector)
    return (0, len(classes_or_attrs), len(types))

site_selector = mobile_tabs[1]
for lang in ("", "ko"):
    for route in ("cc-orch", "cc-orch/workflow", "cc-orch/guide"):
        page = out / lang / route / "index.html"
        html = page.read_text()
        scope = re.search(r'<nav\b[^>]*class="sn-pages"[^>]*>\s*<ul\b[^>]*?(data-astro-cid-[\w-]+)', html)[1]
        kit_selector = f"ul[{scope}]"
        kit_rule = re.search(re.escape(kit_selector) + r"\s*\{([^}]+)\}", html)
        assert kit_rule and "overflow-x:auto" in kit_rule[1], page
        assert "gap:var(--spacing-3)" in kit_rule[1] and "padding:" in kit_rule[1], page
        assert re.search(r'<link\b[^>]*assets/site\.css[^>]*>', html).start() < kit_rule.start(), page
        assert tab_specificity(site_selector) > tab_specificity(kit_selector), (
            f"{page}: {site_selector} {tab_specificity(site_selector)} loses to "
            f"{kit_selector} {tab_specificity(kit_selector)}"
        )
hero = re.search(r'(?:^|})\s*\.hero\s*\{([^}]+)\}', css, re.MULTILINE)[1]
assert "background" not in hero and "border-bottom" in hero
assert any(
    "h1 em" in [selector.strip() for selector in selectors.split(",")]
    and re.search(r"(?:^|;)\s*font-style:\s*normal(?:;|$)", declarations)
    and re.search(r"(?:^|;)\s*color:\s*var\(--accent\)(?:;|$)", declarations)
    for selectors, declarations in re.findall(r"([^{}]+)\{([^{}]+)\}", css)
), "hero emphasis must be upright and use the accent alias"
PY_OUTPUT
then
  ok "b0b deferred font routing, mobile tab clearance, footer links, pressed-state label, hero frame, and hero emphasis"
else
  bad "b0b output regressed"
fi

if python3 - "$W/dist$n" <<'PY_LAYOUT'
import re
import sys
from pathlib import Path

dist = Path(sys.argv[1])
css = re.sub(r"/\*.*?\*/", "", (dist / "assets/site.css").read_text(), flags=re.S)
css = re.sub(r"\s*([{}:;>])\s*", r"\1", css)
problems = []

def check(holds, problem):
    if not holds:
        problems.append(problem)

def rule(selector):
    selector = selector.replace(" > ", ">")
    match = re.search(r"(?:^|})\s*" + re.escape(selector) + r"\{([^}]+)\}", css)
    return match[1] if match else ""

grid = rule(".pj-eds")
check("display:grid" in grid and "grid-template-columns" not in grid and bool(re.search(
    r"@media\s*\(min-width:\s*1024px\)\s*\{\s*\.pj-eds\s*\{\s*grid-template-columns:\s*repeat\(2,", css)),
    "edition cards need one column below 1024px and two columns from 1024px")
check("display:grid" in rule(".pj-pages li"), "page links and descriptions need separate rows")
fits = rule(".pj-fits li")
check("display:flex" in fits and not re.search(r"\b(?:border|background|padding)\s*:", fits),
      "fit items need a plain checklist")

for file in ("index.html", "ko/index.html"):
    page = (dist / file).read_text()
    section = re.search(r'<section\b[^>]*id="editions"[^>]*>(.*?)</section>', page, re.S)[1]
    check(len(re.findall(r'<article\b[^>]*class="[^"]*\bpk-card\b', section)) == 2 and
          not re.search(r'class="card"', section), f"{file}: edition cards must have one frame each")
    check(len(re.findall(r'<li><a\b[^>]*>.*?</a><span>.*?</span></li>', section, re.S)) == 4,
          f"{file}: page descriptions must be separate elements")
    check(section.count('class="pj-fits"') == 2 and "wf-tips" not in section,
          f"{file}: fit items must use the plain list instead of workflow tiles")

figure = rule(".figure > figure")
check(all(re.search(pattern, figure) for pattern in
          (r"border:\s*0", r"background:\s*transparent", r"box-shadow:\s*none")),
      "the figure card must share the section frame")

def media(width, selector, declarations, bound="min"):
    match = re.search(r"@media\s*\(" + bound + r"-width:" + str(width) + r"px\)\s*\{\s*" +
                      re.escape(selector) + r"\{([^}]+)\}", css)
    return match and all(item in match[1] for item in declarations)

def columns(count):
    return f"grid-template-columns:repeat({count},minmax(0,1fr))"

check("grid-template-columns:minmax(0,1fr)" in rule(".cmp.gd-pair") and
      media(860, ".cmp.gd-pair", (columns(2),)), "B1: guide gains and costs need equal tracks from 860px")
check("margin-top:var(--sp-6)" in rule("#compare .gd-pair,.gd-closing"),
      "B2: guide comparison panels need 32px of spacing above and below")
check(all(value in rule(".gd-sub-title") for value in ("margin:var(--s5)", "font-size:var(--fs-md)")),
      "B3: step headings need the h3 size and 40px top margin")
check(media(640, ".gd-steps", (columns(2),)) and media(1024, ".gd-steps", (columns(4),)) and
      media(760, "#guard .wf-tiles", (columns(3),)) and media(1024, ".wf-tiles", (columns(4),)) and
      "grid-column:span 2" not in rule(".wf-tile:nth-child(n+9)"), "B4: card grids need even tracks")
check("border:2px solid var(--line)" in rule(".gd-toc") and
      "font-size:var(--fs-xs)" in rule(".gd-toc-title") and "min-height:44px" in rule(".gd-toc a"),
      "B5: hero TOCs need a frame, small heading and full-size links")
check("min-width:36rem" in rule("#tbl-routing") and
      all(value in rule("#tbl-routing tbody th") for value in ("white-space:nowrap", "overflow-wrap:normal")),
      "B6: give routing columns room and keep risk labels intact")
pill_rule = rule('header[data-pk=site-header] .pk-pill')
check(all(value in pill_rule for value in ("color:var(--ink)", "font-size:var(--fs-sm)", "font-weight:600")),
      "B7: theme and language pills need shared typography")
check(media(479, "#main", ("padding-top:0",), "max") and
      "#main{padding-top:0}.hero{padding-top:var(--sp-6)" in css,
      "B8: the main and hero need a combined 32px top pad on mobile")
check("border:2px solid var(--line)" in rule(".wf-manual li") and
      "border:2px dashed var(--control)" in rule(".board-tag"),
      "B9: use solid step cards and keep the Illustrative badge dashed")
check(media(640, ".stage.wf-loop", ("padding:0", "border:0"), "max"),
      "B10: remove the workflow loop middle frame on mobile")

for locale in ("", "ko"):
    guide = (dist / locale / "cc-orch/guide/index.html").read_text()
    overview = (dist / locale / "cc-orch/index.html").read_text()
    doc = (dist / locale / "cc-doc/index.html").read_text()
    for section_id in ("compare", "costs"):
        section = re.search(rf'<section\b[^>]*id="{section_id}"[^>]*>(.*?)</section>', guide, re.S)[1]
        check('class="cmp gd-pair"' in section and section.count('class="cmp-card') == 2,
              f"B1/B2: {locale}/{section_id} must use the shared grid and keep both cards")
    for html, section_id in ((guide, "files"), (doc, "guard"), (doc, "formats")):
        section = re.search(rf'<section\b[^>]*id="{section_id}"[^>]*>(.*?)</section>', html, re.S)[1]
        check('<h3 class="gd-sub-title">' in section, f"B3: {locale}/{section_id} must retain the step heading")
    for html in (guide, doc):
        toc = re.search(r'<nav\b[^>]*class="gd-toc"[^>]*>.*?</nav>', html, re.S)[0]
        check(toc.count('<li>') == 5, f"B5: {locale} hero TOCs must keep all five links")
    check(bool(re.search(r'<div\b[^>]*class="pk-scroll-region[^>]*role="region"[^>]*tabindex="0"[^>]*>\s*'
                         r'<table\b[^>]*id="tbl-routing"', overview)),
          f"B6: {locale} routing table needs a keyboard-accessible horizontal scroll region")

if problems:
    sys.exit("\n".join(problems))
PY_LAYOUT
then
  ok "b0c landing layout, single figure frames, and gate regressions B1–B10"
else
  bad "b0c landing or figure layout regressed"
fi

if python3 - "$W/dist$n" <<'PY_NOTES'
import re
import sys
from pathlib import Path

dist = Path(sys.argv[1])
routes = ("cc-orch", "cc-orch/workflow", "cc-orch/guide", "cc-doc")
for lang in ("", "ko"):
    for route in routes:
        page = dist / lang / route / "index.html"
        html = page.read_text()
        notes = re.findall(r'<([a-z]+)\b[^>]*class="[^"]*\bcallout\b[^"]*"', html)
        assert notes == ["p"], (page, notes)
        assert re.search(r'<p class="callout[^"]*"><svg\b[^>]*aria-hidden="true"[^>]*>'
                         r'<use href="#i-info"></use></svg><span>[^<]+</span></p>', html), page
        assert not re.search(r'<h[1-6]\b[^>]*id="pk-callout-heading-', html), page
PY_NOTES
then
  ok "b0d all eight callouts render as paragraph notes"
else
  bad "b0d a callout entered the heading outline"
fi

js_source_bytes=$(cat "$R/src/js/"{language,viz,loop}.js | wc -c)
if [ "$(wc -c < "$W/dist$n/assets/site.css")" -lt "$(( $(wc -c < "$R/src/css/site.css") * 9 / 10 ))" ] &&
   [ "$(wc -c < "$W/dist$n/assets/site.js")" -lt "$(( js_source_bytes * 9 / 10 ))" ]; then
  ok "b0e published CSS and JS are each at least 10 percent smaller"
else
  bad "b0e the published site assets were not minified"
fi

fresh; json content/en.json 'j.meta.langName = "{{f:toString}}"'
run 1 "b1 {{f:toString}} is an unknown facts path" "unknown facts path: {{f:toString}}" --out "$W/dist$n"

fresh; json content/en.json 'j.meta.langName = "{{f:codex.constructor}}"'
run 1 "b2 {{f:codex.constructor}} is an unknown facts path" "unknown facts path" --out "$W/dist$n"

fresh; tpl '{copy.urls.constructor}'
run 1 "b3 urls.constructor is an unknown build variable" "unknown build variable {{constructor}}" --out "$W/dist$n"

fresh; tpl "{t('toString')}"
run 1 "b4 t(toString) is a missing content key" "missing content key toString" --out "$W/dist$n"

fresh; json content/en.json 'j.toString = "x"'
run 1 "b5 an en-only toString key is present in en only" "toString: present in en only" --out "$W/dist$n"

fresh
run 1 "b6 constructor is an unknown argument" "unknown argument: constructor" constructor "$W/dist$n"

# a built output, then a shared copy with an extra top-level key in both languages: the build fails and the output stays
backup_owner() {
  node -p 'require("node:crypto").createHash("sha256").update(process.argv[1]).digest("hex")' "$1"
}
fresh; run 0 "b7a unmodified copy builds into the output" "build: OK" --out "$W/dist$n"
cp -R "$W/dist$n" "$W/before"
json content/site.en.json 'j.extra = "x"'; json content/site.ko.json 'j.extra = "x"'
# Simulate a process stopping between the two publication renames.
backup_owner "$W/dist$n" > "$W/dist$n/.cc-site-previous-owner"
mv "$W/dist$n" "$W/.dist$n.cc-site-previous"
run 1 "b7 an extra top-level key in content/site.*.json fails the build" "top-level keys other than site, _claims, _nonclaims: extra" --out "$W/dist$n"
if diff -qr "$W/before" "$W/dist$n" && [ ! -e "$W/.dist$n.cc-site-previous" ]; then
  ok "b7b the earlier output is restored byte for byte before the failed build"
else
  bad "b7b the earlier output was lost or altered"
fi

fresh
out="$W/dist$n"
previous="$W/.dist$n.cc-site-previous"
run 0 "b7c the backup-shaped path can be a separate build output" "build: OK" --out "$previous"
cp -R "$W/before" "$out"
cp -R "$previous" "$W/foreign-before"
run 1 "b7d an unrelated marked build in the backup path is refused" "is not an owned backup for this output" --out "$out"
[ -e "$previous" ] || cp -R "$W/foreign-before" "$previous"
backup_owner "$previous" > "$previous/.cc-site-previous-owner"
cp "$previous/.cc-site-previous-owner" "$W/foreign-before/"
run 1 "b7e a backup claiming the wrong target is refused" "is not an owned backup for this output" --out "$out"
if diff -qr "$W/before" "$out" && diff -qr "$W/foreign-before" "$previous"; then
  ok "b7f both outputs are byte-identical after refusal"
else
  bad "b7f refusal changed an existing output"
fi
[ -e "$previous" ] || cp -R "$W/foreign-before" "$previous"
backup_owner "$out" > "$previous/.cc-site-previous-owner"
mv "$previous/.cc-site-build" "$W/foreign-marker"
run 1 "b7g the owner record alone does not authorize cleanup" "is not an owned backup for this output" --out "$out"
mv "$W/foreign-marker" "$previous/.cc-site-build"
backup_owner "$out" > "$out/.cc-site-previous-owner"
run 0 "b7h retry clears an interrupted owner's record and a verified saved tree" "build: OK" --out "$out"
if [ ! -e "$previous" ] && diff -qr "$W/before" "$out"; then
  ok "b7i retry leaves only the complete output"
else
  bad "b7i retry left stale publication state"
fi
backup_owner "$previous" > "$out/.cc-site-previous-owner"
run 1 "b7j a foreign owner record in the destination aborts" "invalid backup owner record" --out "$out"
if cmp -s <(backup_owner "$previous") "$out/.cc-site-previous-owner"; then
  ok "b7k the foreign record was preserved"
else
  bad "b7k the foreign record was changed"
fi
rm "$out/.cc-site-previous-owner"

cat > "$W/swap.mjs" <<'JS_SWAP'
import fs from 'node:fs';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  const out = process.env.TEST_OUTPUT;
  if ((process.env.TEST_FAILURE === 'aside' && from === out) ||
      (process.env.TEST_FAILURE === 'install' && to === out && from.includes('.tmp-'))) {
    throw Error(`forced ${process.env.TEST_FAILURE} rename failure`);
  }
  return rename(from, to);
};
JS_SWAP
for phase in aside install; do
  TEST_OUTPUT="$out" TEST_FAILURE="$phase" NODE_OPTIONS="--import=$W/swap.mjs" \
    run 1 "b7l $phase rename failure aborts" "forced $phase rename failure" --out "$out"
  if [ ! -e "$previous" ] && diff -qr "$W/before" "$out"; then
    ok "b7m $phase rename failure preserves output byte for byte"
  else
    bad "b7m $phase rename failure changed the output"
  fi
done

cat > "$W/cleanup.mjs" <<'JS_CLEANUP'
import fs from 'node:fs';
import path from 'node:path';

const { rmSync, renameSync } = fs;
const previous = process.env.TEST_PREVIOUS;
const phase = process.env.TEST_FAILURE;
const retired = /^\.cc-site-retired-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.cc-site-previous$/;

fs.renameSync = (from, to) => {
  if (phase === 'rename' && from === previous && retired.test(path.basename(to))) {
    throw Error('forced cleanup failure');
  }
  return renameSync(from, to);
};
fs.rmSync = (file, options) => {
  if (phase === 'remove' && retired.test(path.basename(file))) {
    throw Error('forced cleanup failure');
  }
  return rmSync(file, options);
};
JS_CLEANUP

interrupt_cleanup() {
  local phase="$1" name="$2"
  TEST_PREVIOUS="$previous" TEST_FAILURE="$phase" NODE_OPTIONS="--import=$W/cleanup.mjs" \
    run 1 "$name" "forced cleanup failure" --out "$out"
}

cp -R "$W/before" "$W/full-backup"
backup_owner "$out" > "$W/full-backup/.cc-site-previous-owner"
cp -R "$W/full-backup" "$previous"
interrupt_cleanup rename "b7n the retire rename fails"
if diff -qr "$W/full-backup" "$previous" && ! compgen -G "$W/.cc-site-retired-*" >/dev/null; then
  ok "b7o the failed rename preserves the full backup and removes the reservation"
else
  bad "b7o the backup changed or the reservation remained"
fi
run 0 "b7p a retry retires the full backup" "build: OK" --out "$out"
if [ ! -e "$previous" ] && ! compgen -G "$W/.cc-site-retired-*" >/dev/null && diff -qr "$W/before" "$out"; then
  ok "b7q the retry leaves only the byte-identical output"
else
  bad "b7q the retry changed the output or left a backup"
fi

cp -R "$W/full-backup" "$previous"
interrupt_cleanup remove "b7r removing the retired backup fails"
retired=( "$W"/.cc-site-retired-* )
if [ ! -e "$previous" ] && [ "${#retired[@]}" -eq 1 ] && [ -d "${retired[0]}" ] &&
   diff -qr "$W/full-backup" "${retired[0]}"; then
  ok "b7s the failed removal leaves one full backup at the retired path"
  rm "${retired[0]}/.cc-site-previous-owner"
  cp -a "${retired[0]}" "$W/retired-before"
else
  bad "b7s expected one full backup at the retired path"
fi
run 0 "b7t the next build succeeds with a partly removed retired backup" "build: OK" --out "$out"
if grep -qF -- "build: note: ${retired[0]} is left over from an interrupted cleanup; delete it yourself" "$W/out" &&
   [ ! -e "$previous" ] && diff -qr "$W/retired-before" "${retired[0]}" && diff -qr "$W/before" "$out"; then
  ok "b7u the retry names the retired backup and preserves both trees"
else
  bad "b7u the retry omitted the note or changed a tree" "$W/out"
fi
if [ -d "${retired[0]}" ]; then rm -r "${retired[0]}"; fi

cp -R "$W/full-backup" "$previous"
rm "$previous/.cc-site-previous-owner" "$previous/index.html"
cp -a "$previous" "$W/refused-backup"
run 1 "b7v an interrupted legacy cleanup is refused" "is not an owned backup for this output" --out "$out"
if grep -qF -- "delete $previous yourself" "$W/out" &&
   diff -qr "$W/refused-backup" "$previous" && diff -qr "$W/before" "$out"; then
  ok "b7w refusal gives a manual step and preserves both trees"
else
  bad "b7w refusal changed a tree or omitted the manual step" "$W/out"
fi
rm -r "$previous"

mkdir "$previous"
run 1 "b7x an empty backup directory is refused" "is not an owned backup for this output" --out "$out"
if [ -d "$previous" ] && [ -z "$(ls -A "$previous")" ] && diff -qr "$W/before" "$out"; then
  ok "b7y refusal preserves the empty directory and the output"
else
  bad "b7y refusal changed the empty directory or the output"
fi

fresh
json content/en.json 'j.unused = "x"'; json content/ko.json 'j.unused = "x"'
run 1 "b8 unused copy key" "copy keys the template never uses: unused" --out "$W/dist$n"

fresh
tpl '<img src=" &#9;//example.invalid/probe.svg " alt="">'
run 1 "b9 protocol-relative URL remains after rewrite" "root-relative URL remains: //example.invalid/probe.svg" --out "$W/dist$n"
if [ ! -e "$W/dist$n" ]; then ok "b9b URL failure publishes no output"; else bad "b9b output was published"; fi

fresh
tpl "<div id='how'></div>"
run 1 "b9c an added duplicate anchor fails the build" "duplicate id: how" --out "$W/dist$n"

fresh
printf 'export const probe = 1;\n' > "$R/src/static/probe.js"
printf 'import "/probe.js"; export { probe } from "/probe.js"; import("/probe.js");\n' > "$R/src/static/module.mjs"
tpl '<img id="space-src" src=" &#9;/favicon.svg " alt=""><script is:inline type="module">import "/cc-orch/probe.js";</script>'
run 0 "b9d root-relative module references and whitespace-prefixed attributes can be rewritten" "build: OK" --out "$W/dist$n"
if python3 - "$W/dist$n" <<'PY_ASSETS'
from pathlib import Path
import re
import sys
dist = Path(sys.argv[1])
assert (dist / 'module.mjs').read_text().count('"./probe.js"') == 3, 'external module needs dot-prefixed imports and reexports'
for locale, prefix in (('', '../'), ('ko', '../../')):
    html = (dist / locale / 'cc-orch/index.html').read_text()
    assert re.search(r'id="space-src" src="' + re.escape(prefix) + r'favicon\.svg"', html), locale
    href = './probe.js' if not locale else '../../cc-orch/probe.js'
    assert f'import"{href}"' in html or f'import "{href}"' in html, locale
PY_ASSETS
then ok "b9e external and inline modules retain valid relative specifiers and padded attributes rewrite"
else bad "b9e emitted a bare module specifier or padded root URL"; fi

printf 'import "probe.js";\n' > "$R/src/static/module.mjs"
run 1 "b9f reject a bare file specifier in emitted JS" "bare module specifier: probe.js" --out "$W/bare-js"
printf 'import "./probe.js";\n' > "$R/src/static/module.mjs"
tpl '<script is:inline type="module">import("assets/probe.js");</script>'
run 1 "b9g reject a bare relative-looking specifier in an inline module" "bare module specifier: assets/probe.js" --out "$W/bare-inline"
if [ ! -e "$W/bare-js" ] && [ ! -e "$W/bare-inline" ]; then
  ok "b9h validation failures publish no output"
else
  bad "b9h validation published invalid output"
fi

fresh
tpl '<a data-pk="lang-link" href="#main">Duplicate</a>'
run 1 "b9i a second language link aborts the shell rewrite" "expected one kit language link" --out "$W/dist$n"

fresh
printf 'import(`/a/${x}.js`);\n' > "$R/src/static/module.mjs"
run 1 "b9j a root-relative import template is rejected" 'module.mjs: root-relative dynamic import built at runtime: `/a/${x}.js`' --out "$W/template"
printf 'import("/a-" + x + ".js");\n' > "$R/src/static/module.mjs"
run 1 "b9k a concatenated root-relative import is rejected" 'module.mjs: root-relative dynamic import built at runtime: "/a-" + x + ".js"' --out "$W/concatenation"
if [ ! -e "$W/template" ] && [ ! -e "$W/concatenation" ]; then
  ok "b9l rejected dynamic imports publish no output"
else
  bad "b9l rejected dynamic imports published output"
fi

printf 'import("./a-" + x + ".js");\nimport(name);\nimport("https://example.invalid/" + name);\n' > "$R/src/static/module.mjs"
run 0 "b9m relative, variable, and absolute URL dynamic imports still build" "build: OK" --out "$W/dist$n"
if cmp -s "$R/src/static/module.mjs" "$W/dist$n/module.mjs"; then
  ok "b9n accepted dynamic imports are preserved byte for byte"
else
  bad "b9n accepted dynamic imports changed"
fi

fresh
runtime_import_error='root-relative dynamic import built at runtime'
printf '%s\n' 'import("/a" === name ? "./one.js" : "./two.js");' > "$R/src/static/module.mjs"
run 1 "b13a a comparison operand behind a slash-led literal stays rejected (listed over-rejection)" "$runtime_import_error" --out "$W/comparison"
printf '%s\n' 'import("\/x" + y);' > "$R/src/static/module.mjs"
run 1 "b13c an escaped leading slash in a concatenation is rejected" "$runtime_import_error" --out "$W/escaped-concat"
printf '%s\n' 'import(flag ? "\/x.js" : "./y.js");' > "$R/src/static/module.mjs"
run 1 "b13d an escaped leading slash in a conditional branch is rejected" "$runtime_import_error" --out "$W/escaped-branch"
printf '%s\n' 'import((/* ( */ "/x.js"));' > "$R/src/static/module.mjs"
run 1 "b13e a block comment inside nested import parentheses does not hide a root path" "$runtime_import_error" --out "$W/block-comment"
printf '%s\n' 'import((// )' '"/x.js"));' > "$R/src/static/module.mjs"
run 1 "b13f a line comment inside nested import parentheses does not hide a root path" "$runtime_import_error" --out "$W/line-comment"
printf '%s\n' 'import(flag ? "./one.js" : "/two.js");' > "$R/src/static/module.mjs"
run 1 "b13g a conditional with a root-relative branch is rejected" "$runtime_import_error" --out "$W/conditional"
printf '%s\n' 'import(name || "/fallback.js");' > "$R/src/static/module.mjs"
run 1 "b13h a logical fallback to a root-relative path is rejected" "$runtime_import_error" --out "$W/logical"
printf '%s\n' 'import("" + "/x.js");' > "$R/src/static/module.mjs"
run 1 "b13i an empty-prefix concatenation is rejected" "$runtime_import_error" --out "$W/empty-prefix"
printf '%s\n' 'import("/a".concat(x));' > "$R/src/static/module.mjs"
run 1 "b13j a method call on a root-relative literal stays rejected" "$runtime_import_error" --out "$W/method"
printf '%s\n' 'import(name +);' > "$R/src/static/module.mjs"
run 1 "b13l a malformed import argument is rejected" 'module.mjs: cannot analyze dynamic import: name +' --out "$W/malformed-import"
node -e 'console.log("import(" + "flag ? \"./x\" : ".repeat(4096) + "\"/x\");");' > "$R/src/static/module.mjs"
run 1 "b13m a large conditional is rejected with an import diagnostic" "$runtime_import_error" --out "$W/large-conditional"
printf '%s\n' 'import(("/assets/" + "widget").concat(".js"));' > "$R/src/static/module.mjs"
run 1 "b13n a method call on a concatenation that starts with a root path is rejected" "$runtime_import_error" --out "$W/concat-method"
printf '%s\n' 'import(flag ? [...["/preview.js"]] : "./main.js");' > "$R/src/static/module.mjs"
run 1 "b13o a spread of a root-relative array is rejected" "$runtime_import_error" --out "$W/spread"
printf '%s\n' 'import(name ?? "/x.js");' > "$R/src/static/module.mjs"
run 1 "b13p short-circuit fallbacks that can return a root path are rejected" "$runtime_import_error" --out "$W/short-circuit"
printf '\357\273\277' > "$R/src/static/module.mjs"
cat >> "$R/src/static/module.mjs" <<'JS_IMPORTS'
/* 한글 😀 */
class A extends B { async m() { return import(super.isLegacy ? "./legacy.js" : "./modern.js"); } }
class C { #p = "./x.js"; m() { return import(this.#p); } }
import("./local.js" ?? "/fallback.js");
import("./a.js" || "/b.js");
import("" && "/c.js");
import(true ? "./d.js" : "/e.js");
JS_IMPORTS
run 0 "b13q context-dependent and short-circuited imports build" "build: OK" --out "$W/context-imports"
if cmp -s "$R/src/static/module.mjs" "$W/context-imports/module.mjs"; then
  ok "b13r those accepted imports are preserved byte for byte"
else
  bad "b13r those accepted imports are preserved byte for byte"
fi
printf '%s\n' 'import(`assets/${x}.js`);' > "$R/src/static/module.mjs"
run 1 "b13s a template that starts with literal text stays a bare specifier check" "bare module specifier" --out "$W/literal-template"
printf '%s\n' 'const base = ""; import(`${base}/preview.js`);' > "$R/src/static/module.mjs"
run 1 "b13t a template that starts with an unknown expression stays a bare specifier" "bare module specifier" --out "$W/unknown-template"
printf '%s\n' 'import(`${isDebug ? "./debug" : "release"}.js`);' > "$R/src/static/module.mjs"
run 1 "b13u a template whose conditional can start with a bare name stays a bare specifier" "bare module specifier" --out "$W/bare-template-branch"
printf '%s\n' 'function f() { return import(super.isLegacy ? "./legacy.js" : "./modern.js"); }' > "$R/src/static/module.mjs"
run 1 "b13v super outside a method fails closed" "cannot analyze dynamic import" --out "$W/invalid-super"
printf '%s\n' 'import(`${flag ? "./debug" : "./release"}.js`);' > "$R/src/static/module.mjs"
run 1 "b13w a leading-expression template stays a bare specifier (listed over-rejection)" "bare module specifier: *.js" --out "$W/leading-template"
printf '%s\n' 'import("/preview" === mode ? (target ??= "./default.js") : "./main.js");' > "$R/src/static/module.mjs"
run 1 "b13x the slash-led conditional with a logical assignment is rejected" "$runtime_import_error" --out "$W/logical-assignment"
printf '%s\n' 'import((`${debug ? "./debug" : "release"}.js`));' > "$R/src/static/module.mjs"
run 1 "b13y a parenthesised template starting with an expression keeps the bare check" "bare module specifier: *.js" --out "$W/parenthesised-template"
if [ ! -e "$W/comparison" ] && [ ! -e "$W/escaped-concat" ] && [ ! -e "$W/escaped-branch" ] && [ ! -e "$W/block-comment" ] &&
   [ ! -e "$W/line-comment" ] && [ ! -e "$W/conditional" ] && [ ! -e "$W/logical" ] &&
   [ ! -e "$W/empty-prefix" ] && [ ! -e "$W/method" ] && [ ! -e "$W/malformed-import" ] &&
   [ ! -e "$W/large-conditional" ] && [ ! -e "$W/concat-method" ] && [ ! -e "$W/spread" ] &&
   [ ! -e "$W/short-circuit" ] && [ ! -e "$W/literal-template" ] && [ ! -e "$W/unknown-template" ] &&
   [ ! -e "$W/bare-template-branch" ] && [ ! -e "$W/invalid-super" ] && [ ! -e "$W/leading-template" ] &&
   [ ! -e "$W/logical-assignment" ] && [ ! -e "$W/parenthesised-template" ]; then
  ok "b13k rejected guard cases publish no output"
else
  bad "b13k rejected guard cases published output"
fi

fresh
cat > "$W/guard-corpus.json" <<'JSON_GUARD'
[
  {"id":"b9d-literals","file":"module.mjs","src":"import \"/probe.js\"; export { probe } from \"/probe.js\"; import(\"/probe.js\");","head":"accept"},
  {"id":"b9d-inline-html","file":"cc-orch/index.html","src":"<img id=\"space-src\" src=\" &#9;/favicon.svg \" alt=\"\"><script type=\"module\">import \"/cc-orch/probe.js\";</script>","head":"accept"},
  {"id":"b9f-bare-static","file":"module.mjs","src":"import \"probe.js\";","head":"reject"},
  {"id":"b9g-bare-dynamic","file":"module.mjs","src":"import(\"assets/probe.js\");","head":"reject"},
  {"id":"b9g-inline-bare","file":"cc-orch/index.html","src":"<script type=\"module\">import(\"assets/probe.js\");</script>","head":"reject"},
  {"id":"b9j-root-template","file":"module.mjs","src":"import(`/a/${x}.js`);","head":"reject"},
  {"id":"b9k-root-concatenation","file":"module.mjs","src":"import(\"/a-\" + x + \".js\");","head":"reject"},
  {"id":"b9m-safe-computed","file":"module.mjs","src":"import(\"./a-\" + x + \".js\");\nimport(name);\nimport(\"https://example.invalid/\" + name);","head":"accept"},
  {"id":"b13a-comparison","file":"module.mjs","src":"import(\"/a\" === name ? \"./one.js\" : \"./two.js\");","head":"reject"},
  {"id":"b13c-escaped-concatenation","file":"module.mjs","src":"import(\"\\/x\" + y);","head":"reject"},
  {"id":"b13d-escaped-branch","file":"module.mjs","src":"import(flag ? \"\\/x.js\" : \"./y.js\");","head":"reject"},
  {"id":"b13e-block-comment","file":"module.mjs","src":"import((/* ( */ \"/x.js\"));","head":"reject"},
  {"id":"b13f-line-comment","file":"module.mjs","src":"import((// )\n\"/x.js\"));","head":"reject"},
  {"id":"b13g-conditional","file":"module.mjs","src":"import(flag ? \"./one.js\" : \"/two.js\");","head":"reject"},
  {"id":"b13h-fallback","file":"module.mjs","src":"import(name || \"/fallback.js\");","head":"reject"},
  {"id":"b13i-empty-prefix","file":"module.mjs","src":"import(\"\" + \"/x.js\");","head":"reject"},
  {"id":"b13j-method","file":"module.mjs","src":"import(\"/a\".concat(x));","head":"reject"},
  {"id":"b13l-malformed","file":"module.mjs","src":"import(name +);","head":"reject"},
  {"id":"b13m-large","file":"module.mjs","src":"import(flag ? \"./x\" : \"/x\");","head":"reject"},
  {"id":"b13n-concatenation-method","file":"module.mjs","src":"import((\"/assets/\" + \"widget\").concat(\".js\"));","head":"reject"},
  {"id":"b13o-spread","file":"module.mjs","src":"import(flag ? [...[\"/preview.js\"]] : \"./main.js\");","head":"reject"},
  {"id":"b13p-short-circuit","file":"module.mjs","src":"import(name ?? \"/x.js\");","head":"reject"},
  {"id":"b13q-context","file":"module.mjs","src":"\uFEFF/* 한글 😀 */\nclass A extends B { async m() { return import(super.isLegacy ? \"./legacy.js\" : \"./modern.js\"); } }\nclass C { #p = \"./x.js\"; m() { return import(this.#p); } }\nimport(\"./local.js\" ?? \"/fallback.js\");\nimport(\"./a.js\" || \"/b.js\");\nimport(\"\" && \"/c.js\");\nimport(true ? \"./d.js\" : \"/e.js\");\n","head":"accept"},
  {"id":"b13s-literal-template","file":"module.mjs","src":"import(`assets/${x}.js`);","head":"reject"},
  {"id":"b13t-unknown-template","file":"module.mjs","src":"const base = \"\"; import(`${base}/preview.js`);","head":"reject"},
  {"id":"b13u-bare-template-branch","file":"module.mjs","src":"import(`${isDebug ? \"./debug\" : \"release\"}.js`);","head":"reject"},
  {"id":"b13v-invalid-super","file":"module.mjs","src":"function f() { return import(super.isLegacy ? \"./legacy.js\" : \"./modern.js\"); }","head":"reject"},
  {"id":"b13w-leading-template","file":"module.mjs","src":"import(`${flag ? \"./debug\" : \"./release\"}.js`);","head":"reject"},
  {"id":"b13x-logical-assignment","file":"module.mjs","src":"import(\"/preview\" === mode ? (target ??= \"./default.js\") : \"./main.js\");","head":"reject"},
  {"id":"b13y-parenthesised-template","file":"module.mjs","src":"import((`${debug ? \"./debug\" : \"release\"}.js`));","head":"reject"},
  {"id":"review-comparison-spread","file":"module.mjs","src":"const mode = \"/preview\"; import(\"/preview\" === mode ? [...[\"/preview.js\"]] : \"./main.js\")","head":"reject"},
  {"id":"review-decided-fallback","file":"module.mjs","src":"import(\"./local.js\" ?? \"/fallback.js\")","head":"accept"},
  {"id":"review-later-spread","file":"module.mjs","src":"import([\"./viewer.js#layers=\", ...[\"/preview\", \"base\"]])","head":"reject"},
  {"id":"review-single-later-spread","file":"module.mjs","src":"import([\"./viewer.js#layers=\", ...[\"/preview\"]])","head":"reject"},
  {"id":"review-nested-fallback","file":"module.mjs","src":"import((isDebug ? \"./debug.js\" : \"./release.js\") ?? \"/fallback.js\")","head":"reject"},
  {"id":"review-dot-template","file":"module.mjs","src":"import(`.${isDebug ? \"/debug\" : \"/release\"}.js`)","head":"reject"},
  {"id":"review-template-short-circuit","file":"module.mjs","src":"import(`${(debug && \"./debug\") || \"./viewer\"}.js`)","head":"reject"},
  {"id":"review-template-empty-branch","file":"module.mjs","src":"import(`${debug ? \"./debug/\" : \"\"}./viewer.js`)","head":"reject"},
  {"id":"review-classic-script","file":"module.mjs","src":"<!-- compatibility\nimport(\"./viewer/\" + mode);","head":"reject"},
  {"id":"review-bom","file":"module.mjs","src":"\uFEFFimport(\"/preview.js\");","head":"accept"},
  {"id":"bom-parenthesised-template","file":"module.mjs","src":"\uFEFFimport((`${debug ? \"./debug\" : \"release\"}.js`));","head":"accept"},
  {"id":"bom-escaped-concatenation","file":"module.mjs","src":"\uFEFFimport(\"\\/x\" + y);","head":"accept"},
  {"id":"review-initialized-logical-assignment","file":"module.mjs","src":"const mode = \"/preview\"; let target = \"/preview.js\"; import(\"/preview\" === mode ? (target ??= \"./default.js\") : \"./main.js\");","head":"reject"},
  {"id":"review-property-assignment","file":"module.mjs","src":"import((\"/assets/preview.js\"[0] ??= \"./\") + \"preview.js\");","head":"reject"},
  {"id":"review-opaque-comparison-branch","file":"module.mjs","src":"import(\"/a\" === m ? target : \"./b\")","head":"reject"},
  {"id":"escaped-literal","file":"module.mjs","src":"import(\"\\/x.js\")","head":"accept"},
  {"id":"commented-literal","file":"module.mjs","src":"import(/* c */ \"/x.js\")","head":"accept"},
  {"id":"hex-escaped-literal","file":"module.mjs","src":"import(\"\\x2fassets/x.js\");","head":"accept"},
  {"id":"hex-escaped-concatenation","file":"module.mjs","src":"import(\"\\x2fassets/\" + x);","head":"reject"},
  {"id":"escaped-root-template","file":"module.mjs","src":"import(`\\/a/${x}`)","head":"reject"},
  {"id":"regex","file":"module.mjs","src":"import(/x/)","head":"reject"},
  {"id":"array","file":"module.mjs","src":"import([\"/a\"])","head":"reject"},
  {"id":"await","file":"module.mjs","src":"import(await \"/x\")","head":"reject"},
  {"id":"assignment","file":"module.mjs","src":"import(x = \"/a\")","head":"reject"},
  {"id":"sequence-floor","file":"module.mjs","src":"import((\"/a\", name))","head":"reject"},
  {"id":"and-floor","file":"module.mjs","src":"import(\"/a\" && name)","head":"reject"},
  {"id":"relative-assignment","file":"module.mjs","src":"import(flag ? (t ??= \"./d.js\") : \"./m.js\")","head":"accept"},
  {"id":"private-name","file":"module.mjs","src":"class C { #p = \"./x.js\"; m() { return import(this.#p); } }","head":"accept"},
  {"id":"template-branch-bare","file":"module.mjs","src":"import(debug ? \"./debug.js\" : `assets/${1}.js`);","head":"accept"},
  {"id":"escaped-relative-template","file":"module.mjs","src":"import(`.\\/${part}.js`);","head":"reject"},
  {"id":"parenthesised-escaped-relative-template","file":"module.mjs","src":"import((`.\\/${part}.js`));","head":"reject"},
  {"id":"parenthesised-cooked-relative-template","file":"module.mjs","src":"import((`\\u002e\\x2f${part}/${name}.js`));","head":"reject"},
  {"id":"parenthesised-escaped-root-template","file":"module.mjs","src":"import((`\\/a/${x}`));","head":"reject"},
  {"id":"parenthesised-invalid-template-escape","file":"module.mjs","src":"import((`./bad\\xZ${x}`));","head":"reject"},
  {"id":"missing-argument","file":"module.mjs","src":"import();","head":"reject"},
  {"id":"empty-module","file":"module.mjs","src":"","head":"accept"}
]
JSON_GUARD
if (set -o pipefail
    mkdir "$W/old" &&
      git -C "$ROOT" archive f010bc0 | tar -x -C "$W/old" &&
      ln -s "$ROOT/node_modules" "$W/old/node_modules"
   ) && node --input-type=module - "$W/old" "$R" "$W/guard-corpus.json" <<'JS_DIFFERENTIAL'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [oldDir, headDir, corpusFile] = process.argv.slice(2);
const guards = [];
for (const dir of [oldDir, headDir]) {
  const script = path.join(dir, 'scripts/build.mjs');
  const harness = path.join(dir, 'scripts/guard-harness.mjs');
  const source = fs.readFileSync(script, 'utf8');
  const main = '\nmain();\n';
  if (!source.endsWith(main)) throw new Error(`${script} must end with main();`);
  fs.writeFileSync(harness, source.slice(0, -main.length) +
    '\nexport { assetReferences, initModuleLexer, BuildError };\n');
  const guard = await import(pathToFileURL(harness).href);
  await guard.initModuleLexer;
  guards.push(guard);
}

function verdict({ assetReferences, BuildError }, src, file) {
  try {
    const out = assetReferences(src, file, true);
    assetReferences(out, file, false);
    return { result: 'accept', out };
  } catch (error) {
    if (!(error instanceof BuildError)) throw error;
    return { result: 'reject' };
  }
}

const corpus = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
let failures = 0;
for (const { id, file, src, head: expected } of corpus) {
  // Expand the same deep conditional used by the full build case.
  const input = id === 'b13m-large' ? src.replace('flag ? "./x" : ', '$&'.repeat(4096)) : src;
  try {
    const [old, head] = guards.map((guard) => verdict(guard, input, file));
    if (head.result === 'accept' && old.result === 'reject') throw new Error('head accepts an input f010bc0 rejects');
    if (head.result !== expected) throw new Error(`head ${head.result}, expected ${expected}`);
    if (head.result === 'accept' && head.out !== old.out) throw new Error('accepted output differs');
    console.log(`ok   - b14 ${id} (f010bc0=${old.result}, head=${head.result})`);
  } catch (error) {
    console.error(`FAIL - b14 ${id}: ${error.message}`);
    failures++;
  }
}
if (failures) process.exitCode = 1;
else console.log(`ok   - b14z differential corpus: ${corpus.length} inputs, 0 looser than f010bc0`);
JS_DIFFERENTIAL
then
  pass=$((pass + 1))
else
  bad "b14 differential corpus failed"
fi

fresh
out="$W/dist with spaces"
(cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$out") >"$W/concurrent1" 2>&1 & one=$!
(cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$out") >"$W/concurrent2" 2>&1 & two=$!
wait "$one"; first=$?
wait "$two"; second=$?
if [ "$first" = 0 ] && [ "$second" = 0 ]; then
  ok "b10 two builds publish to the same output"
  run 0 "b10b concurrent output matches a third build" "compare: PASS" --compare "$out"
  # Verify lock coverage on each read of the destination without relying on race timing.
  cat > "$W/guard.mjs" <<'JS_GUARD'
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const out = process.env.TEST_OUTPUT;
const lock = path.join(path.dirname(out), `.${path.basename(out)}.cc-site-lock`);
for (const name of ['realpathSync', 'lstatSync', 'readdirSync']) {
  const original = fs[name];
  fs[name] = Object.assign((file, ...args) => {
    if (file === out && spawnSync('flock', ['--exclusive', '--nonblock', lock, 'true']).status !== 1) {
      throw new Error(`output guard read without the publication lock: ${name}`);
    }
    return original(file, ...args);
  }, original);
}
JS_GUARD
  TEST_OUTPUT="$out" NODE_OPTIONS="--import=$W/guard.mjs" \
    run 0 "b10c the publication lock covers every destination guard read" "build: OK" --out "$out"
  printf 'x' | dd of="$out/index.html" bs=1 seek=0 count=1 conv=notrunc status=none
  run 1 "b11 --compare catches one changed byte" "different: index.html" --compare "$out"
else
  bad "b10 first concurrent build, exit $first" "$W/concurrent1"
  bad "b10 second concurrent build, exit $second" "$W/concurrent2"
fi

fresh
cp -a "$W/dist1" "$W/minify-before"
printf '\nconst invalidJavaScript = ;\n' >>"$R/src/js/language.js"
run 1 "b12 a minifier error preserves the previous output" "Transform failed" --out "$W/dist1"
if diff -qr "$W/minify-before" "$W/dist1"; then
  ok "b12b the previous output still matches byte for byte"
else
  bad "b12b the previous output changed after a minifier error"
fi

echo "# build tests: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
