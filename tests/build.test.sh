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
    for route in ("", "cc-orch", "cc-orch/workflow", "cc-orch/guide", "cc-doc"):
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

if problems:
    sys.exit("\n".join(problems))
PY_LAYOUT
then
  ok "b0c responsive edition cards, separate page rows, plain fit lists, and single figure frames"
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
fresh; run 0 "b7a unmodified copy builds into the output" "build: OK" --out "$W/dist$n"
cp -R "$W/dist$n" "$W/before"
json content/site.en.json 'j.extra = "x"'; json content/site.ko.json 'j.extra = "x"'
# Simulate a process stopping between the two publication renames.
mv "$W/dist$n" "$W/.dist$n.cc-site-previous"
run 1 "b7 an extra top-level key in content/site.*.json fails the build" "top-level keys other than site, _claims, _nonclaims: extra" --out "$W/dist$n"
if diff -qr "$W/before" "$W/dist$n" && [ ! -e "$W/.dist$n.cc-site-previous" ]; then
  ok "b7b the earlier output is restored byte for byte before the failed build"
else
  bad "b7b the earlier output was lost or altered"
fi

fresh
json content/en.json 'j.unused = "x"'; json content/ko.json 'j.unused = "x"'
run 1 "b8 unused copy key" "copy keys the template never uses: unused" --out "$W/dist$n"

fresh
tpl '<img src="//example.invalid/probe.svg" alt="">'
run 1 "b9 protocol-relative URL remains after rewrite" "root-relative URL remains: //example.invalid/probe.svg" --out "$W/dist$n"
if [ ! -e "$W/dist$n" ]; then ok "b9b URL failure publishes no output"; else bad "b9b output was published"; fi

fresh
tpl "<div id='how'></div>"
run 1 "b9c an added duplicate anchor fails the build" "duplicate id: how" --out "$W/dist$n"

fresh
out="$W/dist with spaces"
(cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$out") >"$W/concurrent1" 2>&1 & one=$!
(cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$out") >"$W/concurrent2" 2>&1 & two=$!
wait "$one"; first=$?
wait "$two"; second=$?
if [ "$first" = 0 ] && [ "$second" = 0 ]; then
  ok "b10 two builds publish to the same output"
  run 0 "b10b concurrent output matches a third build" "compare: PASS" --compare "$out"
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
