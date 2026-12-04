#!/usr/bin/env bash
# Tests for the facts check of scripts/qa.mjs. Run from anywhere: bash tests/qa-facts.test.sh
# Build a pristine copy into a temporary dist. Each case then mutates one input of a separate
# copy and runs source checks against the pristine output. Astro accessor calls are also checked
# through the production build.
# Names inherited from Object.prototype (toString, constructor, __proto__, ...) must not resolve.
# QA_SCRIPT=/path/to/qa.mjs tests that file instead of scripts/qa.mjs. Nothing here touches the real dist/.
set -u
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
QA="${QA_SCRIPT:-$ROOT/scripts/qa.mjs}"
[ -f "$QA" ] || { echo "no such file: $QA" >&2; exit 2; }
W="$(mktemp -d "${TMPDIR:-/tmp}/qa-facts-test.XXXXXX")" || { echo "cannot create temp dir" >&2; exit 2; }
trap 'rm -rf "$W"' EXIT
pass=0 fail=0 n=0
ok()  { pass=$((pass + 1)); echo "ok   - $1"; }
bad() { fail=$((fail + 1)); echo "FAIL - $1"; [ -n "${2:-}" ] && sed 's/^/       /' "$2" | head -20; }

# fresh: new copy of the inputs in $R, with $QA as its scripts/qa.mjs
fresh() {
  n=$((n + 1)); R="$W/repo$n"
  mkdir -p "$R" && (cd "$ROOT" && cp -R src scripts content kit fonts facts.json package.json "$R/") && ln -s "$ROOT/node_modules" "$R/node_modules" && cp "$QA" "$R/scripts/qa.mjs" \
    || { echo "cannot copy inputs" >&2; exit 2; }
}
# Exercise the same accessor syntax used in Astro frontmatter.
inject() {
  node -e 'const fs = require("node:fs"); const file = process.argv[1]; const src = fs.readFileSync(file, "utf8");
    const quote = String.fromCharCode(39);
    const key = process.argv[2]; if (!/^[A-Za-z0-9_.]+$/.test(key)) process.exit(1);
    fs.writeFileSync(file, src.replace("\n---\n", "\nconst { f } = copy\nf(" + quote + key + quote + ")\n---\n"));' \
    "$R/src/components/pages/Overview.astro" "$1" || { echo "cannot edit Overview.astro" >&2; exit 2; }
}
# run: expected-status (PASS|FAIL), name, expected-output-fragment
run() {
  local want="$1" name="$2" frag="$3" code
  [ "$want" = PASS ] && code=0 || code=1
  (cd "$R" && DIST="$W/dist" node scripts/qa.mjs --static --only facts) >"$W/out" 2>&1; local got=$?
  if [ "$got" -ne "$code" ]; then bad "$name: exit $got, want $code" "$W/out"
  elif ! grep -qF -- "QA facts $want" "$W/out"; then bad "$name: missing 'QA facts $want'" "$W/out"
  elif ! grep -qF -- "$frag" "$W/out"; then bad "$name: missing '$frag'" "$W/out"
  else ok "$name (QA facts $want)"; fi
}

fresh
(cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$W/dist") >"$W/build.out" 2>&1 \
  || { echo "cannot build the pristine copy" >&2; sed 's/^/    /' "$W/build.out" | head -20 >&2; exit 2; }

run PASS "q0 unmodified copy passes" "all resolve"

# Exercise copy placeholders separately so they cannot mask missed accessor calls.
inject_copy() {
  node -e 'const fs = require("node:fs"); const file = process.argv[1]; const src = JSON.parse(fs.readFileSync(file, "utf8"));
    src.meta.description += " {{f:" + process.argv[2] + "}}"; fs.writeFileSync(file, JSON.stringify(src));' \
    "$R/content/en.json" "$1" || { echo "cannot edit copied content" >&2; exit 2; }
}

i=0
for key in toString constructor __proto__ claude.toString codex.implement.hasOwnProperty; do
  i=$((i + 1)); fresh; inject "$key"
  (cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$R/output") >"$W/out" 2>&1
  if [ "$?" -eq 1 ] && grep -qF -- "unknown facts path: {{f:$key}}" "$W/out" && [ ! -e "$R/output" ]; then
    ok "q$i f($key) fails the build before publication"
  else
    bad "q$i f($key) did not fail the build as expected" "$W/out"
  fi
  run FAIL "q$i component f($key) does not resolve" "{{f:$key}} does not resolve in facts.json"
done

fresh; inject claude.dev
if (cd "$R" && env -u SITE_URL node scripts/build.mjs --out "$R/output") >"$W/out" 2>&1; then
  ok "q6 f(claude.dev) builds"
else
  bad "q6 f(claude.dev) did not build" "$W/out"
fi
run PASS "q6 component f(claude.dev) resolves" "all resolve"

fresh; inject_copy codex.implement.hasOwnProperty
run FAIL "q7 invalid placeholder in copy does not resolve" "{{f:codex.implement.hasOwnProperty}} does not resolve in facts.json"

echo "# qa-facts tests: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
