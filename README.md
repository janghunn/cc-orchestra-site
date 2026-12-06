# cc-orchestra-site

The public site of the cc-orchestra project and its two editions: cc-orch, a multi-agent harness that connects
Claude Code and Codex CLI, and cc-doc, the edition for document work.
Ten static pages, five English and Korean pairs built with paper-kit, on three levels.

| level | pages |
|---|---|
| project | the project page (`/`, `/ko/`): both editions, which fits, side by side |
| cc-orch edition (`/cc-orch/`) | the cc-orch overview (`/cc-orch/`, `/ko/cc-orch/`), a research-workflow case study (`/cc-orch/workflow/`, `/ko/cc-orch/workflow/`) and a beginners' guide (`/cc-orch/guide/`, `/ko/cc-orch/guide/`) |
| cc-doc edition | the cc-doc page (`/cc-doc/`, `/ko/cc-doc/`) |

Four redirect pages keep the old addresses of the workflow and guide pages working (`/workflow/`, `/guide/`,
`/ko/workflow/`, `/ko/guide/`), and the project page forwards the old overview fragments (`/#how` and the
like) to `/cc-orch/`. The pages describe the architecture and the workflow only: no source code of the
harness, no install command, no third-party requests.

## Repository layout

| path | what |
|---|---|
| `src/pages/` | Astro routes, with matching entry points under `ko/` |
| `src/components/` | page compositions, shared shell, and interactive figure markup |
| `src/lib/copy.ts`, `src/css/`, `src/js/` | validated copy access, site styles and figure controllers |
| `kit/` | vendored paper-kit files, font assets and generated tokens. `kit/VENDOR.json` records the Studio commit and file hashes. |
| `content/project.en.json`, `content/project.ko.json` | every project-page string, and the text of the redirect pages (`moved.*`); `_claims` / `_nonclaims` map each string to a claim or mark it as UI text |
| `content/en.json`, `content/ko.json` | the same for the cc-orch overview page |
| `content/workflow.en.json`, `content/workflow.ko.json` | the same for the workflow page |
| `content/guide.en.json`, `content/guide.ko.json` | the same for the beginners' guide page |
| `content/doc.en.json`, `content/doc.ko.json` | the same for the cc-doc page |
| `content/site.en.json`, `content/site.ko.json` | the shared navigation labels (`site.*`), readable from every template; no claims |
| `content/claims.md` | one row per factual claim, with the source line it rests on |
| `facts.json` | model, effort and count values injected into the copy (`{{f:key}}`) |
| `fonts/ko/` | official S-Core Dream files and Korean licence materials |
| `content/legacy-fragments.json` | the 43 overview ids forwarded by the baseline build |
| `content/content-diff-expected.json` | reviewed differences from the baseline, with a reason for each |
| `scripts/build.mjs` | stages Astro, validates output and publishes `dist/` |
| `scripts/qa.mjs` and helpers | the QA checks below |
| `safety-grep.sh`, `safety-url-allow.txt`, `tests/` | the pre-publish content-safety check and its tests |
| `.github/workflows/deploy.yml` | build, safety check and GitHub Pages deploy |

## Build

Requires Linux with `flock`, Node.js 22.19 or later, and the dependencies from `npm ci`. The static content checks use Python 3 with tar extraction filters.

```sh
npm ci
npm run build
```

The build validates the JSON copy and facts, then stages the vendored kit, site-owned Astro sources,
assets and resolved copy outside the checkout. Astro renders ten content pages. The build verifies
copy usage, converts generated root-relative references to document-relative paths, and adds the four
redirect pages and static files. It publishes the complete tree to `dist/` under a lock. The output
includes `assets/`, `_astro/`, `fonts/`, `favicon.svg`, `robots.txt` and `.nojekyll`.

If the build stops while removing the old backup, it can leave a
`.cc-site-retired-<id>.cc-site-previous` directory next to the output. Later builds are not blocked
by it and never delete it. The name alone does not show that the build made it, since another
output or a directory you made can carry the same name, so check its contents before you decide
what to do with it. If the build cannot verify that it owns the backup at the canonical path, it
stops and names that path. If you no longer need that backup, delete it by hand and rerun the build.
After a power cut, rebuild the output and rerun any vendor update that was in progress.

The build rewrites literal imports such as `import("/x.js")` to relative paths. For computed imports,
it keeps the earlier rule rejecting argument text that starts with a quote followed by `/`. It also
rejects arguments whose parsed value can start with `/`. The bare-specifier check covers interpolated
templates that form the whole argument, with or without extra parentheses. It rejects templates that
begin with `${...}` or a bare text prefix. A template inside a conditional or other expression skips
that check. Use `./`, `../`, or a URL scheme as the literal prefix. The check does not trace values
through variables, calls, property lookups, or call arguments. A script with a computed import must
parse as a module. As before, the module lexer skips an import immediately after a file-leading
byte-order mark, so the build skips rewriting and checking that import.

Known over-rejections include slash-led literals used in comparisons or `&&`, templates beginning
with `${...}`, classic scripts with `<!--` comments, some array spreads and nested `??` expressions,
and method or property access on a slash-led value.

`node scripts/build.mjs --out DIR` writes to another output directory.
`node scripts/build.mjs --compare DIR` rebuilds in scratch space and reports every missing, extra or
byte-different file. Use the same Node and locked dependency versions and the same `SITE_URL` for both builds.

GitHub Pages cannot send HTTP redirects, so each old address holds a small page in its
language (`noindex`) that leaves with `location.replace(<new address> + location.search + location.hash)`,
with a `<meta http-equiv="refresh">` and a visible link to the new address as fallbacks; without
JavaScript the refresh drops the query and the fragment. They carry no hreflang link and no `SITE_URL`, are
linked from no page, and are outside the Lighthouse and crawl page counts. The build combines the
43 frozen ids with the ids of the rendered cc-orch overview that the project page does not use. The
inline script sends these fragments to `cc-orch/` (keeping the
query and the hash), on load and when the hash changes on the open page; a fragment the project page owns (`#main`, `#compare`, ...) stays on the project page.
Without JavaScript an old fragment opens the project page at its top.

`SITE_URL` (environment) is the public base URL, ending in `/`. It is used only for the two
`<link rel="alternate" hreflang>` tags per content page, which Lighthouse requires to be absolute. Without it the
build uses a reserved `.invalid` placeholder, so a local build never contains the real address. CI sets
it from the Pages configuration.

## Updating paper-kit

Use a full commit SHA from the local Studio checkout. The update replaces or removes installed kit
files only if the previous manifest lists them. It can adopt an unlisted file whose bytes already
match. It stops and names a file that blocks an update. The update also stops and names a kit
directory that exists only under a different spelling, as on a case-insensitive filesystem. The
vendor check names unlisted files.

```sh
node kit/vendor.mjs update --studio "$STUDIO_REPO" --commit "$STUDIO_COMMIT"
node kit/vendor.mjs check --studio "$STUDIO_REPO"
```

To recover an interrupted update, rerun the same command. A retry at a different commit stops and
names the path if it finds a file named like its temporary files that it cannot verify against
that commit, or a conflicting file from an interrupted first update. Finish the interrupted update
at its original commit before updating again. The vendor check names every unlisted kit file,
including any temporary file the earlier version of the tool left, and the tool never removes
them. Review the new manifest and run QA after updating the pin.

## Explained differences

- The kit provides the skip link and keeps the existing wording.
- The kit theme button uses the shared theme label and a pressed state in place of the old pair of action labels.
- The footer adds the S-Core Dream and Geist licence links.
- Korean copy has 55 source strings with commas removed after connective endings under rule C-11. The
  expected diff lists the resulting rendered occurrences. Figure captions retain their wording and
  are compared within their own figures. The language link's extended accessible name is set from
  the original labels by the site script.

## QA

```sh
SAFETY_PRIVATE_PATTERNS=<private patterns file> npm run qa          # everything
SAFETY_PRIVATE_PATTERNS=<private patterns file> npm run qa:static   # no browser, no sockets
npm run test:safety                                                 # safety-grep tests only
bash tests/check-claims.test.sh                                     # claims-checker tests (synthetic)
bash tests/build.test.sh                                            # build-script tests (temp copies)
bash tests/publish-steps.test.sh                                    # Publishing block, throwaway repos
bash tests/content-diff.test.sh                                     # Static comparison and mutation cases
python3 scripts/content_diff.py dist                               # Compare all 14 pages against 993d62b
node scripts/browser-qa.mjs --shots "$SHOTS_DIR"                     # 40 PNGs and a digest manifest
node scripts/lighthouse.mjs --compare 993d62b --out "$REPORT_DIR"     # Baseline and HEAD, 16 comparison cells
```

`npm run qa` prints one `QA <id> PASS|FAIL|SKIP <detail>` line per check and exits 1 on any FAIL.
A check that runs a child process passes only if the child launched, exited 0 and printed its own
success line; a child that cannot start or is killed is a FAIL.
`DIST=<dir>` checks another output directory (the `build` step writes there). `CLAIMS_SOURCE_REPO` and
`CLAIMS_WORKSPACE_ROOTS` are passed on to the `claims` check (see below).

| id | what it checks | in `qa:static` |
|---|---|---|
| `build` | rebuild and confirm that all 14 HTML files were produced | yes |
| `facts` | unresolved placeholders and fact references in copy and Astro sources | yes |
| `structure` | shell landmarks, same-language navigation, absolute hreflang pair, EN/KO structure, baseline anchors and enclosing sections, frozen fragment forwarding and redirect metadata | yes |
| `safety`, `safety-tests` | source and dist scans with private patterns required, plus scanner fixtures | yes |
| `no-network` | same-origin resource URLs and network API checks over the built HTML, CSS and JS | yes |
| `fonts` | official Geist and S-Core Dream hashes and Korean-only OTF declarations | yes |
| `budgets` | gzip sizes of 40 KiB per HTML file, 25 KiB CSS, 30 KiB JS and 144 KiB combined EN fonts. Korean OTF sizes are reported separately. | yes |
| `contrast` | light and dark token and component checks, with 4.5:1 for text and 3:1 for UI | yes |
| `claims` | copy-to-claim mappings and source citations | yes |
| `deps` | pinned dependencies, matching lockfile and documented install scripts | yes |
| `content` | text, links, media, facts, anchors, SVG geometry, table cells and redirect contracts. Unexpected differences and stale expected entries fail. | yes |
| `vendor` | hashes and bytes match the pinned Studio commit. Set `STUDIO_REPO` to enable. | yes |
| `browser` | Chrome layout, shell and links; axe; rendered contrast; keyboard and focus rings across all 40 page, theme and width cells; font loads; reduced motion; differential figure interactions; redirect, fragment and language navigation; all 14 routes at the Pages prefix; loopback requests | no |
| `lighthouse` | Mobile thresholds on all ten content pages using medians of 3 runs. Performance ≥ 95, Accessibility = 100, Best Practices ≥ 95 and SEO ≥ 95. | no |
| `links` | linkinator crawls local links and fragments from the root and reaches all ten content pages | no |

Set `CHROME_PATH` to override the system Chrome. Browser checks need loopback and local Chrome.
`node scripts/serve.mjs dist --prefix /cc-orchestra-site/ --port 18421` serves an immutable snapshot on
loopback. With no port specified it binds an ephemeral port. Screenshot output must be a new directory.
Lighthouse scores are loopback measurements. Comparison mode builds both Git revisions and retains the
three valid reports per revision, route and preset when every sample succeeds.

Keep the `993d62b` commit in the clone to run the content, anchor, figure and Lighthouse comparisons.
Saved-language redirects and in-place language switching use client-side JavaScript. Preferences do
not sync across tabs. SVG symbol IDs support the icons and are excluded from the navigation-anchor contract.

Claims source forms. A source token is `path:line[-line]@<sourceSha>` (a file of the cc-orchestra
repository at `facts.json` `sourceSha`), `path:line[-line]@<docSourceSha>` (the same at the optional second
pin `facts.json` `docSourceSha`; the cc-doc rows use it) or `ws:<alias>/<path>:line[-line]@<YYYY-MM-DD>` (a file inside a
research workspace, read on that date; the path is relative, without `..`). Tokens are separated by `; `.
Alias `site` is this repository and is always checked. The other aliases are private: their directories
come from `CLAIMS_WORKSPACE_ROOTS`, a file kept outside this repository with one `alias<TAB>dir` per line
(`#` comments; a relative dir resolves from the file's directory). With it set, an unknown alias, a
missing file or a range past the end of the file fails; without it those citations are checked for format
only and the PASS line says so. `CLAIMS_SOURCE_REPO=<cc-orchestra checkout>` does the same for the
`@<sourceSha>` and `@<docSourceSha>` citations, each against the commit it names.

## Safety grep

```sh
./safety-grep.sh <dir-or-file> [--denylist FILE] [--private FILE] [--require-private]
                 [--allow URL --allow-count N] [--redact] [--source-mode]
```

Exit 0 is clean, 1 means hits, 2 is an error (missing target, missing or unreadable denylist or private
file, bad `--allow`, grep or temp-file failure). An error never counts as clean; 1 and 2 both block a
publish.

- Every text file under the target is scanned, whatever its extension (binary files such as the OTF fonts
  are skipped); file and directory names relative to the target are scanned too (class `file-name`).
- Built-in classes are generic: home paths, harness state paths, mount paths, IPv4, IPv6 (including
  forms ending in `::`), local host names, host:port, machine contexts, e-mail addresses, secret tokens,
  source-code shapes, and `unlisted-url` (any absolute URL that does not start with a prefix in
  `safety-url-allow.txt`).
- **Private patterns** (the owner handle, machine and host names, mount names, the private repository
  URL, a third-party endpoint) are never committed. They load from `--private FILE`, else
  `$SAFETY_PRIVATE_PATTERNS`, else `$HOME/.config/cc-orchestra-site/private-patterns.tsv`. Format: one
  `class<TAB>extended-regex` per line, `#` comments; hits are reported as `private:<class>` without the
  matched text. Without the file the grep prints `NOTE: private patterns not loaded`;
  `--require-private` turns that into exit 2. `npm run qa` and CI always require it.
- `--denylist FILE` adds fixed strings (one per line, `#` comments); hits never print the matched text.
- `--source-mode` scans the repository source (tracked and untracked, not ignored files) with the
  private, denylist and secret-token classes only. The exact synthetic token strings listed in
  `tests/synthetic-tokens.txt` (used on purpose by the fixtures; each must match the secret-token class)
  are exempt there; any other token-shaped string, in `tests/fixtures/` or anywhere else, is a hit.
- `--redact` prints `file:line` only.
- `tests/fixtures/` holds synthetic samples (documentation addresses, `example` domains, fake tokens) that
  hit every built-in class; `tests/private-patterns.sample` and `tests/denylist.sample` are synthetic
  samples for the private and denylist classes.

**The one listed allowance.** CI passes `--allow <Pages base URL> --allow-count 20`. That single URL
(`https://<owner>.github.io/<repo>/`, the only accepted form) is exempt from every private class
(`private:*`) and from `unlisted-url`, and from no other built-in class and not from the denylist: its
exact occurrences are blanked and each private pattern is re-tested on the rest of the line, so any other
match on that line still hits. It must occur exactly 20 times in `dist/` (the two
hreflang links on each of the ten content pages; the redirect pages hold none); any other count fails with `HIT [allow-count]`. The repository and a local
build contain the owner handle zero times.

## Publishing (hand steps, not automated)

`main` starts as an empty initial commit. It holds neither the site nor the deploy workflow, so the
reviewed branch must be merged into `main` before the push; a push of the empty `main` publishes nothing.

1. Create an empty public repository, with no README, licence or `.gitignore`:
   `gh repo create <owner>/<repo> --public`.
2. Set the repository secret `SAFETY_PRIVATE_PATTERNS` from the private patterns file, without printing
   it: `gh secret set SAFETY_PRIVATE_PATTERNS --repo <owner>/<repo> < <private patterns file>`.
3. Set Settings > Pages > Source to "GitHub Actions" (or
   `gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`).
4. Set `SITE_BRANCH` to the reviewed branch and `REMOTE_URL` to the new repository's URL, then run the
   block below from this repository. It is safe to re-run after any failure: the merge happens only once,
   `main` must hold the deploy workflow before anything is pushed, and an existing `origin` is kept only
   if its one fetch URL and its one push URL, after any `insteadOf` or `pushInsteadOf` rewrite, both equal
   `REMOTE_URL` (a second URL or a rewrite stops the block). The push names its destination
   (`refs/heads/main`), so no `remote.origin.push` mapping applies, and sends no tags, even with
   `push.followTags` set.

   ```sh
   # Pushes main only: no other branch, no tags.
   test -n "$SITE_BRANCH" && test -n "$REMOTE_URL" &&
     git switch main &&
     { git merge-base --is-ancestor "$SITE_BRANCH" main || git merge --no-ff --no-edit "$SITE_BRANCH"; } &&
     git cat-file -e main:.github/workflows/deploy.yml &&
     { git remote get-url origin >/dev/null 2>&1 || git remote add origin "$REMOTE_URL"; } &&
     test "$(git remote get-url --all origin)" = "$REMOTE_URL" &&
     test "$(git remote get-url --push --all origin)" = "$REMOTE_URL" &&
     git push -u --no-follow-tags origin main:refs/heads/main
   ```

5. The push to `main` starts the `deploy` workflow. The workflow builds with `SITE_URL` taken from the
   Pages configuration (and refuses the placeholder), runs the safety grep on `dist` and on the source
   with the private patterns required, and deploys only if both exit 0. Every action is pinned to a full
   commit SHA. If the run failed because a step above was missing, complete that step and run
   `gh workflow run deploy`.

## Fonts

All content pages self-host variable Geist and Geist Mono from `dist/fonts/` under the SIL Open
Font License in `OFL-Geist.txt`. With JavaScript enabled, a first visit starts with metric-matched
local fallbacks. The site loads Geist after the window load event and first contentful paint.
If switching would move visible content, the page keeps the fallback and starts in Geist on the
next page view. Returning visits activate Geist immediately and use the HTTP cache when available.
With JavaScript disabled, Geist loads normally with font swapping. Korean pages also load S-Core Dream weights 400 and 700 from
`dist/fonts/ko/` after first paint. The official OTF files are distributed unchanged with their
checksums and licence notes. The footers link both licences, and Korean footers retain the S-Core Dream credit.

## Dependencies

Runtime dependencies: none. `devDependencies`, exact versions, all published at least 14 days before
they were locked (`npm install --save-exact --before=<date>`); `package-lock.json` is committed and
`npm ci` installs exactly what it lists.

| package | version | used by |
|---|---|---|
| `astro` | 6.4.8 | renders the site with paper-kit |
| `@tailwindcss/vite` | 4.3.5 | compiles the kit styles through Vite |
| `tailwindcss` | 4.3.5 | provides the kit stylesheet and utility classes |
| `vite` | 7.3.8 | bundles Astro assets |
| `playwright-core` | 1.64.1 | `scripts/browser-qa.mjs`; drives the system Chrome. Chosen over `playwright` so that nothing ever offers to download a browser. |
| `@axe-core/playwright` | 4.14.0 | axe-core runs in `scripts/browser-qa.mjs` |
| `axe-core` | 4.14.0 | the accessibility rules (`@axe-core/playwright` loads it) |
| `lighthouse` | 13.5.0 | `scripts/lighthouse.mjs`; launches the system Chrome through `chrome-launcher`, downloads nothing |
| `linkinator` | 8.1.0 | the `links` check in `scripts/qa.mjs` |

The lockfile lists three packages with install scripts. `esbuild` selects and verifies its native
bundler binary for Vite, `sharp` checks its native image library for Astro, and `fsevents` is an
optional macOS file watcher. The dependency check requires each package with an install script to be listed here.
