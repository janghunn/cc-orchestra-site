#!/usr/bin/env bash
# Exercise the checker on the migrated build and independently mutate one contract at a time.
set -eu
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
work="$(mktemp -d "${TMPDIR:-/tmp}/cc-content-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
node scripts/build.mjs --out "$work/pristine" > "$work/build.log" 2>&1 || { cat "$work/build.log"; exit 1; }
python3 scripts/content_diff.py "$work/pristine" > "$work/pass.log" || { cat "$work/pass.log"; exit 1; }
grep -E '^CONTENT-DIFF: PASS ' "$work/pass.log"

python3 - "$work" <<'PY'
from contextlib import contextmanager
from pathlib import Path
import json
import re
import shutil
import subprocess
import sys

work = Path(sys.argv[1])
expected = Path("content/content-diff-expected.json")
script = ["python3", "scripts/content_diff.py"]
pristine = work / "pristine"
failures = 0


def run(dist, args=(), failure=None):
    result = subprocess.run([*script, str(dist), *args], capture_output=True, text=True)
    success = failure is None
    if success:
        assert result.returncode == 0 and "CONTENT-DIFF: PASS" in result.stdout, result.stdout + result.stderr
    else:
        assert result.returncode == 1 and "CONTENT-DIFF: FAIL" in result.stdout, result.stdout + result.stderr
        for detail in (failure,) if isinstance(failure, str) else failure:
            assert detail in result.stdout, result.stdout


@contextmanager
def case(name):
    global failures
    try:
        yield
    except AssertionError as error:
        failures += 1
        detail = str(error).splitlines()
        print(f"FAIL - {name}: {detail[0] if detail else 'assertion failed'}")
    else:
        print("ok - " + name)


def change(name, file, pattern, replacement, failure, args=()):
    with case(name):
        fixture = work / name
        shutil.copytree(pristine, fixture)
        target = fixture / file
        source = target.read_text(encoding="utf-8")
        changed, count = re.subn(pattern, replacement, source, count=1)
        assert count == 1, "mutation did not apply"
        target.write_text(changed, encoding="utf-8")
        run(fixture, args, failure)


change("removed fact", "cc-orch/index.html", r'Opus 5\.5', '', "UNEXPECTED /cc-orch/ #")
change("changed link", "cc-orch/index.html", r'(<a\b[^>]*\shref=")workflow/(")', r'\1incorrect/\2', "/links")
change("dropped figure id", "cc-orch/index.html", r'\sid="fig-arch"', '', "anchor fig-arch")
change("changed Korean sentence", "ko/cc-orch/index.html", r'필요하며', '필요하지 않으며', "UNEXPECTED /ko/cc-orch/ #")
change("dropped SVG path", "cc-orch/index.html", r'<path\b(?=[^>]*\bclass="vb-link")[^>]*>(?:</path>)?', '', "figure #fig-providers/SVG")
change("changed table cell", "index.html", r'(<td\b[^>]*>)([^<]+)(</td>)', r'\1\2 EXTRA\3', "table #tbl-editions/rows")
change("changed redirect script target", "workflow/index.html", r'(location\.replace\(")\.\./cc-orch/workflow/', r'\1../cc-orch/guide/', "redirect/script")
change("changed redirect refresh target", "ko/guide/index.html", r'(url=)\.\./cc-orch/guide/', r'\1../cc-orch/workflow/', "redirect/refresh")
change("added main text and link outside the existing sections", "cc-orch/index.html",
       r'(<main\b[^>]*>)', r'\1<p>Additional copy <a href="../">additional link</a>.</p>',
       ("UNEXPECTED /cc-orch/ body/text", "UNEXPECTED /cc-orch/ body/links"))
change("added body media outside the existing sections", "cc-orch/index.html",
       r'(<main\b[^>]*>)', r'\1<img src="../extra.png" alt="Additional diagram">',
       "UNEXPECTED /cc-orch/ body/media")
change("added visually hidden text", "cc-orch/index.html",
       r'(<header\b[^>]*>)', r'\1<span class="sr-only">Additional accessible copy</span>',
       "UNEXPECTED /cc-orch/ header/text")
change("changed redirect explanation", "workflow/index.html",
       r'(<body>\s*<p>)[^<]+', r'\1This redirect has a different explanation. ',
       "UNEXPECTED /workflow/ redirect/body/text")
change("added redirect media", "workflow/index.html",
       r'(<body>)', r'\1<img src="../extra.png" alt="Additional diagram">',
       "UNEXPECTED /workflow/ redirect/body/media")
change("emptied referenced SVG symbol", "cc-orch/workflow/index.html",
       r'(<symbol\b[^>]*\bid="i-chart"[^>]*>).*?(</symbol>)', r'\1\2',
       "UNEXPECTED /cc-orch/workflow/ figure #fig-loop/symbols")
change("changed meta description", "ko/cc-orch/index.html",
       r'(<meta name="description" content=")[^"]+', r'\1Different description',
       "UNEXPECTED /ko/cc-orch/ head/description")
change("changed page title", "cc-orch/index.html", r'<title>[^<]+</title>',
       '<title>Different title</title>', "UNEXPECTED /cc-orch/ head/title")

def wrong_language_label(link):
    opening = re.sub(r'\saria-label="[^"]*"', '', link[1])
    return opening + ' aria-label="Different language link">'


change("changed static language link name", "cc-orch/index.html",
       r'(<a\b(?=[^>]*\bdata-pk="lang-link")[^>]*)>', wrong_language_label,
       "UNEXPECTED /cc-orch/ language link name")
change("removed runtime language name", "cc-orch/index.html",
       r'\sdata-other-name="[^"]+"', '',
       "UNEXPECTED /cc-orch/ language link runtime name")
change("emptied runtime language label", "cc-orch/index.html",
       r'(data-other-label=)"[^"]+"', r'\1""',
       "UNEXPECTED /cc-orch/ language link runtime name")
change("changed runtime language name", "cc-orch/index.html",
       r'(data-other-name=)"[^"]+"', r'\1"Different language"',
       "UNEXPECTED /cc-orch/ language link runtime name")
change("hidden body subtree remains excluded", "cc-orch/index.html", r'(<main\b[^>]*>)',
       r'\1<div hidden><p>Hidden copy</p><a href="../">Hidden link</a><img src="../extra.png"></div>',
       None)
change("duplicate ID", "cc-orch/index.html", r'(<main\b[^>]*>)', r'\1<div id="main"></div>', "duplicate id main")
change("empty page", "cc-doc/index.html", r'(?s).+', '', "anchor main")

altered = json.loads(expected.read_text(encoding="utf-8"))
altered.append(dict(route="", record="footer/text", before="a", after="b", reason="fixture"))
m = work / "stale.json"
m.write_text(json.dumps(altered), encoding="utf-8")
with case("stale expected entry"):
    run(pristine, ("--expected", str(m)), "STALE")

m.write_text("[{", encoding="utf-8")
with case("malformed expected file"):
    run(pristine, ("--expected", str(m)), "Expecting property name")

missing = work / "missing"
shutil.copytree(pristine, missing)
(missing / "ko/guide/index.html").unlink()
with case("missing redirect"):
    run(missing, failure="No such file")

change("c1 an id inside a template is not recorded", "cc-orch/index.html", r'(<main\b[^>]*>)',
       r'\1<template><div id="main"></div></template>', None)
decoy = ('<template><div hidden data-site-controls data-other-label="Decoy label" data-other-name="Decoy"></div>'
         '<a data-pk="lang-link" href="../">Decoy</a></template>')
change("c2 a template language control and link are not read", "cc-orch/index.html", r'(<body\b[^>]*>)',
       r'\1' + decoy, None)
change("c3 an SVG inside a template in a figure is not recorded", "cc-orch/index.html",
       r'(<figure\s+id="fig-arch"[^>]*>)', r'\1<template><svg><path d="M0 0L1 1"></path></svg></template>', None)
change("c4 a symbol inside a template is not used", "cc-orch/workflow/index.html", r'</body>',
       '<template><symbol id="i-chart"></symbol></template></body>', None)
change("c5 redirect metadata inside a template is not recorded", "workflow/index.html", r'(<body>)',
       r'\1<template><meta http-equiv="refresh" content="0; url=../elsewhere/">'
       '<script>location.replace("../elsewhere/" + location.search + location.hash)</script></template>', None)
change("c6 the real hidden control is still compared behind a template decoy", "cc-orch/index.html",
       r'(<body\b[^>]*>)([\s\S]*?\bdata-other-name=)"한국어"', r'\1' + decoy + r'\2"Different language"',
       "UNEXPECTED /cc-orch/ language link runtime name")
change("c7 a whitespace-only change to the runtime language name and label is not a change", "cc-orch/index.html",
       r'data-other-label="Read this page in Korean"(\s+)data-other-name="한국어"',
       r'data-other-label="Read  this page&#10;in Korean "\1data-other-name="  한국어 "', None)

theme_expected = json.loads(expected.read_text(encoding="utf-8"))
theme = next(entry for entry in theme_expected if entry["route"] == "cc-orch/" and entry["record"] == "theme labels")
theme["after"] = [["Dark theme", "Switch to dark theme", "", ""]]
theme_file = work / "theme.json"
theme_file.write_text(json.dumps(theme_expected), encoding="utf-8")
theme_button = r'(<button\b[^>]*\bdata-pk="theme-toggle"[^>]*)>'
change("c8 a whitespace-only change to a theme label is not a change", "cc-orch/index.html", theme_button,
       r'\1 aria-label="  Switch to dark&#10;  theme ">', None, ("--expected", str(theme_file)))
change("c9 a real theme label change is still a change", "cc-orch/index.html", theme_button,
       r'\1 aria-label="Switch to light theme">', "UNEXPECTED /cc-orch/ theme labels", ("--expected", str(theme_file)))
change("c10 a template directly inside an SVG is a live SVG element and is recorded", "cc-orch/index.html",
       r'(<figure\s+id="fig-arch"[^>]*>[\s\S]*?<svg\b[^>]*>)',
       r'\1<template><path d="M0 0L1 1"></path></template>', "UNEXPECTED /cc-orch/ figure #fig-arch/SVG")
change("c11 a template element carrying the language control attributes is read like the runtime selector",
       "cc-orch/index.html", r'(<body\b[^>]*>)',
       r'\1<template data-site-controls data-other-name="Wrong" data-other-label="Wrong"></template>',
       "UNEXPECTED /cc-orch/ language link runtime name")
change("c12 an id on a template element itself is recorded", "cc-orch/index.html", r'(<main\b[^>]*>)',
       r'\1<template id="main"></template>', "duplicate id main")
change("c13 a template control inside inline SVG is live and still read", "cc-orch/index.html", r'(<body\b[^>]*>)',
       r'\1<svg><template><g data-site-controls data-other-name="Wrong" data-other-label="Wrong"></g></template></svg>',
       "UNEXPECTED /cc-orch/ language link runtime name")
change("c14 a template control under a non-HTML MathML annotation is live and still read",
       "cc-orch/index.html", r'(<body\b[^>]*>)',
       r'\1<math><annotation-xml encoding="application/xml"><template>'
       '<mrow data-site-controls data-other-name="Wrong" data-other-label="Wrong"></mrow>'
       '</template></annotation-xml></math>', "UNEXPECTED /cc-orch/ language link runtime name")
change("c15 a template under an HTML MathML annotation stays inert", "cc-orch/index.html", r'(<main\b[^>]*>)',
       r'\1<math><annotation-xml encoding="TEXT/HTML"><template><div id="main"></div></template>'
       '</annotation-xml></math>', None)

sys.exit(int(failures > 0))
PY
echo '# content-diff tests: 40 mutation checks and 1 hidden-content control passed'
