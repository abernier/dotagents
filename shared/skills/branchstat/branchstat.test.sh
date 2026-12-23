#!/usr/bin/env bash
# branchstat.test.sh — bucketing and rendering tests for branchstat.sh.
#
# It drives the shell entry point, so it covers both halves: the git and cloc
# plumbing here, and the bucketing, rollup and rendering in
# branchstat.report.mts that it pipes into. That is why it stayed the net when
# those moved out of a jq program and into TypeScript, again when the pair moved
# out of one repo and into a package, and again when it left that repo for a
# user-level skill — every assertion below held across the ports.
#
# Scope: the classifier, the module rollup, and a smoke test per renderer. The
# regexes drift silently when a naming convention changes, and they are pure — a
# path in, a bucket out. The rollup is the same kind of thing: a path in, a
# module out, and a wrong grouping still reads as a plausible table. Rendering is
# format-only, but a broken `--md` surfaces as a malformed PR comment rather than
# a failing command, so each renderer gets one end-to-end call. The git and cloc
# plumbing in between needs nothing: it runs on every invocation and fails loudly.
set -u

# Run from a git hook, or from anything else that exports GIT_DIR/GIT_WORK_TREE,
# `cd` into a temp dir does NOT escape them — so without scrubbing, the
# `git init` / `git branch -M main` calls below address the REAL repo: they set
# core.bare=true (breaking `git status` in every worktree) and force-rename the
# checked-out branch onto main. Clear every repo-local git env var so the temp
# repos below are truly isolated.
# shellcheck disable=SC2046  # intentional word-splitting of the var-name list
unset $(git rev-parse --local-env-vars)

script="$(cd "$(dirname "$0")" && pwd)/branchstat.sh"
fails=0
pass(){ printf '  \033[32m✓\033[0m %s\n' "$1"; }
fail(){ printf '  \033[31m✗\033[0m %s\n' "$1"; fails=$((fails + 1)); }

# Rows carry a share bar between the name and the counts, drawn in block
# characters. Every assertion below is about the name or the numbers, so they
# read a de-barred copy: dropping every byte outside printable ASCII removes the
# blocks whether or not this sed is multibyte-aware, and the elision ellipsis
# with them. The bar has assertions of its own.
debar(){ sed 's/[^ -~]//g'; }

# bucket <path> <expected> [why]
bucket(){
  local got
  got="$(echo "$1" | bash "$script" --no-config --classify | cut -d' ' -f1)"
  if [ "$got" = "$2" ]; then
    pass "${3:-$1} → $2"
  else
    fail "${3:-$1} — expected [$2], got [$got]"
  fi
}

echo "branchstat:"

bucket src/App.tsx source
bucket src/Calibration.camera.ts source
bucket scripts/branchstat.sh source "a tooling script is logic, not config"
bucket .claude/hooks/symlink-env-to-worktree.sh source "an agent hook is logic too"
bucket db/migrations/014_count_lifetime_supporters.sql source
bucket lang/en.json source "product strings, not a knob"
bucket index.html source

bucket src/App.test.ts tests
bucket src/App.scene.browser.test.ts tests "a dotted test suffix still reads as a test"
bucket e2e/scenario.spec.ts tests
bucket e2e/gestures.ts tests "an e2e helper is test code"
bucket tests/unit.py tests "generic tests/ directory"
bucket .claude/hooks/memory-write-guard.test.sh tests
bucket src/__tests__/legacy.ts tests

bucket .prettierrc.json config
bucket branchstat.json config "what a repo disowns as product code, at its root"
bucket .claude/settings.json config "Claude Code's own settings still belong there"
bucket .github/workflows/release.yml config
bucket .github/actions/setup/action.yml config
bucket .husky/pre-commit config
bucket .gitignore config
bucket packages/www/.gitignore config "a nested dotfile counts too"
bucket .env.development config
bucket .env.test config "dotfile without trailing dot after test stays config"
bucket deploy/config.toml config
bucket .github/workflows/chromatic.yml config "CI workflow stays config"

bucket pnpm-lock.yaml excluded "universal lockfile suffix"
bucket Cargo.lock excluded "universal .lock extension"
bucket README.md excluded "prose excluded by default"
bucket docs/guide.mdx excluded "docs tree excluded by default"

# --classify answers alone, but it is not a positional special case: it parses
# like every other flag, wherever the caller puts it. It used to be read off $1
# only, so anything before it died on "unknown option".
anywhere="$(echo src/App.tsx | bash "$script" --md --no-config --classify)"
[ "$anywhere" = "source src/App.tsx" ] &&
  pass "--classify: parses in any position" ||
  fail "--classify: parses in any position — got [$anywhere]"

# ── Custom branchstat.json, extends, defaults:false, precedence ───────────────
cfg_suite="$(mktemp -d)"

cat > "$cfg_suite/branchstat.json" <<'EOF'
{
  "exclude": ["baseline/results/", "*.pbxproj", "/root-only/"],
  "tests": ["*Test.kt", "*Tests.swift", "androidTest/", "src/test/"],
  "config": ["*.gradle", "*.gradle.kts", "*.plist", "AndroidManifest.xml", "*.config.*"],
  "source": ["scripts/special.config.ts"]
}
EOF

bucket_cfg(){
  local got
  got="$(echo "$2" | bash "$script" --config "$1" --classify | cut -d' ' -f1)"
  if [ "$got" = "$3" ]; then
    pass "${4:-$2} → $3"
  else
    fail "${4:-$2} — expected [$3], got [$got]"
  fi
}

bucket_cfg "$cfg_suite/branchstat.json" mobile/core/src/test/kotlin/PushCryptoTest.kt tests "kotlin test via config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/ios-core/Tests/PineCoreTests/PushCryptoTests.swift tests "swift test via config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/android/app/src/androidTest/java/LibWebRtcTest.kt tests "androidTest dir via config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/android/app/build.gradle config "gradle build via config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/ios/App/Info.plist config "Info.plist via config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/android/app/src/main/AndroidManifest.xml config "AndroidManifest via config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/ios/App/App.xcodeproj/project.pbxproj excluded "pbxproj excluded via config"
bucket_cfg "$cfg_suite/branchstat.json" baseline/results/t00.json excluded "nested dir excluded via config"
bucket_cfg "$cfg_suite/branchstat.json" root-only/a.ts excluded "root-anchored /dir/ excludes at root"
bucket_cfg "$cfg_suite/branchstat.json" nested/root-only/a.ts source "root-anchored /dir/ leaves nested alone"
bucket_cfg "$cfg_suite/branchstat.json" scripts/special.config.ts source "source rescue overrides config"
bucket_cfg "$cfg_suite/branchstat.json" vite.config.ts config "*.config.* matches config"
bucket_cfg "$cfg_suite/branchstat.json" mobile/android/app/src/main/java/MainActivity.kt source "product kotlin stays source"

# extends: directory target (resolves <dir>/branchstat.json) + child additive rules
mkdir -p "$cfg_suite/apps/child"
cat > "$cfg_suite/apps/child/branchstat.json" <<'EOF'
{
  "extends": "../..",
  "exclude": ["lang/fr.json"],
  "tests": ["*.stories.*"]
}
EOF
bucket_cfg "$cfg_suite/apps/child" mobile/android/app/build.gradle config "extends dir: inherits parent config"
bucket_cfg "$cfg_suite/apps/child" src/Card.stories.tsx tests "extends dir: adds child test pattern"
bucket_cfg "$cfg_suite/apps/child" lang/fr.json excluded "extends dir: adds child exclude"
bucket_cfg "$cfg_suite/apps/child" lang/en.json source "extends dir: keeps non-excluded sibling"

# defaults: false drops built-in defaults completely
cat > "$cfg_suite/minimal.json" <<'EOF'
{
  "defaults": false,
  "tests": ["*_test.go"]
}
EOF
bucket_cfg "$cfg_suite/minimal.json" README.md source "defaults:false stops excluding markdown"
bucket_cfg "$cfg_suite/minimal.json" src/App.test.ts source "defaults:false drops built-in *.test.*"
bucket_cfg "$cfg_suite/minimal.json" pkg/foo_test.go tests "defaults:false keeps explicit rules"

# extends cycle and missing target fail loudly (exit 2)
printf '{ "extends": "./b.json" }\n' > "$cfg_suite/a.json"
printf '{ "extends": "./a.json" }\n' > "$cfg_suite/b.json"
cycle_err="$(echo x.ts | bash "$script" --config "$cfg_suite/a.json" --classify 2>&1)"
cycle_status=$?
[ "$cycle_status" = "2" ] && case "$cycle_err" in *cycle*) true ;; *) false ;; esac &&
  pass "extends: cycle fails with exit 2" ||
  fail "extends: cycle fails with exit 2 — got status $cycle_status [$cycle_err]"

printf '{ "extends": "./does-not-exist.json" }\n' > "$cfg_suite/broken.json"
missing_err="$(echo x.ts | bash "$script" --config "$cfg_suite/broken.json" --classify 2>&1)"
missing_status=$?
[ "$missing_status" = "2" ] && case "$missing_err" in *"not found"*) true ;; *) false ;; esac &&
  pass "extends: missing target fails with exit 2" ||
  fail "extends: missing target fails with exit 2 — got status $missing_status [$missing_err]"

rm -rf "$cfg_suite"

# ── Renderers ────────────────────────────────────────────────────────────────
# A throwaway repo with one file per bucket, so both renderings have something
# to show in every row, and a dot-scoped family in the source bucket so the
# rollup has both levels to render.
has(){ case "$2" in *"$1"*) pass "$3" ;; *) fail "$3 — missing [$1]" ;; esac; }

if command -v cloc > /dev/null; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  (
    cd "$tmp" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    # A dot-scoped family (Plane, Plane.tile, Plane.tile.label) so the module
    # rollup has something to roll up, plus a lone file so the "when applicable"
    # case is exercised in the same run. Plane.tile holds two files, and it is
    # not the module's only sub-scope, so the sub-module level must appear.
    for i in $(seq 20); do printf 'export const a%s = %s\n' "$i" "$i"; done > Plane.tile.ts
    printf 'export const l = 1\n' > Plane.tile.label.ts
    printf 'export const p = 1\n' > Plane.ts
    printf 'export const b = 2\n' > b.ts
    printf 'test("a", () => {})\n' > Plane.test.ts
    printf 'name = "x"\n' > config.toml
    # Excluded from the breakdown, counted by the total: the two numbers have to
    # be able to disagree for either assertion below to mean anything.
    for i in $(seq 5); do printf 'prose %s\n' "$i"; done > README.md
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m work
  )
  text="$(cd "$tmp" && bash "$script" main~1)"
  md="$(cd "$tmp" && bash "$script" --md main~1)"

  has "source" "$text" "text: names the source bucket"
  has "net" "$text" "text: labels the net column"

  # The headline is the whole diff, git's own defaults, which is what a PR page
  # reports — README.md included, though nothing below the line counts it. It is
  # pinned as a literal rather than recomputed here: recomputing it with the same
  # command the script runs would assert only that git is deterministic.
  # 7 files, 30 lines: 25 of code and config, 5 of prose.
  total="7 files changed, 30 insertions(+) · as GitHub counts it"
  has "$total" "$text" "text: the total counts the whole diff, as GitHub does"
  has "$total" "$md" "md: the total counts the whole diff, as GitHub does"
  case "$text" in
    *README*) fail "text: an excluded file reached the breakdown" ;;
    *) pass "text: the total counts what the breakdown excludes, and only it" ;;
  esac
  has "## Branch size — net diff by bucket" "$md" "md: emits the heading"
  has '```text' "$md" "md: fences the report"
  has "net lines of source" "$md" "md: leads with the source net"
  # The repro line names the skill, base included, and never the script's own
  # path: that is the caller's harness, a home directory nobody else has.
  has 'Reproduce locally with `/branchstat main~1`' "$md" \
    "md: names the command that reproduces it"
  case "$md" in
    *"$script"*) fail "md: leaked the script's own path" ;;
    *) pass "md: keeps the script's own path out" ;;
  esac
  ofmd="$(cd "$tmp" && bash "$script" --md --of main main~1)"
  has 'Reproduce locally with `/branchstat --of main main~1`' "$ofmd" \
    "md: the repro line carries --of"
  has "Data for " "$md" "md: carries the shared footer's revision line"
  # CI runs it from a checkout of its own, at a path no reader of the comment
  # has — so what the footer tells them to run is the caller's to say.
  override="$(cd "$tmp" && BRANCHSTAT_REPRO='make size' bash "$script" --md main~1)"
  has 'Reproduce locally with `make size`' "$override" \
    "md: \$BRANCHSTAT_REPRO names the repro line"
  case "$text" in
    *"Reproduce locally"*) fail "text: leaked the markdown footer" ;;
    *) pass "text: keeps the markdown footer out" ;;
  esac
  has "Plane carries 96%" "$text" "text: names the module that took the charge"
  has "Plane carries 96%" "$md" "md: names the module that took the charge"
  has "<details><summary>Per module" "$md" "md: folds the rollup away"

  # The rollup: Plane holds three of the four source files, and its subtotal has
  # to be the sum of them — a header that reports anything else is worse than no
  # header at all. b.ts stands alone, so it must stay a plain row: a module
  # header over a single file only repeats it.
  mdmod="$(printf '%s\n' "$md" | debar | grep -E '^ +Plane +\+' | tr -s ' ' | sed 's/^ *//')"
  [ "$mdmod" = "Plane +22 ~0 -0 +22" ] &&
    pass "md: the module row carries its subtotal" ||
    fail "md: the module row carries its subtotal — got [$mdmod]"
  has "b.ts" "$md" "md: a lone file keeps no module header"
  # Depth is indentation now, so the levels nest as deep as the names go and the
  # sub-module sits strictly inside its module.
  mdsub="$(printf '%s\n' "$md" | debar | grep -cE '^      Plane\.tile +\+')"
  [ "$mdsub" = "1" ] &&
    pass "md: the sub-module nests one level inside its module" ||
    fail "md: the sub-module nests one level inside its module — got $mdsub rows"
  # Both renderings nest the same, all the way down: a level only exists where it
  # splits something, so descending costs a handful of rows and names the
  # sub-module that took the charge. Only length still separates them.
  txsub="$(printf '%s\n' "$text" | debar | grep -cE '^      Plane\.tile +\+')"
  [ "$txsub" = "1" ] &&
    pass "text: nests the sub-module too" ||
    fail "text: nests the sub-module too — got $txsub rows"
  # A module row names the module and nothing else — the files are right under
  # it, so a count only repeated what is already on screen.
  modrow="$(printf '%s\n' "$text" | debar | grep -E '^    Plane +\+' | tr -s ' ' | sed 's/^ *//')"
  [ "$modrow" = "Plane +22 ~0 -0 +22" ] &&
    pass "text: the module row is its name and its subtotal" ||
    fail "text: the module row is its name and its subtotal — got [$modrow]"
  # The bar. Stripping every ASCII byte leaves it alone on the line, which needs
  # no multibyte-aware tool and so behaves the same under any locale.
  #
  # It is a share of the bucket total, not of the report: Plane is 22 of the 23
  # source lines, and 96% of an eight-column bar is seven columns and five
  # eighths. A report-wide denominator — 25 lines, tests and config folded in —
  # would draw a shorter bar on every row and still look deliberate.
  planebar="$(printf '%s\n' "$text" | grep -E '^    Plane ' | tr -d '\000-\177')"
  [ "$planebar" = "███████▋" ] &&
    pass "text: the bar is a share of its bucket" ||
    fail "text: the bar is a share of its bucket — got [$planebar]"
  # A row that made the report draws something: one line of 23 is 4%, well under
  # half a column, and it still has to be visible.
  leafbar="$(printf '%s\n' "$text" | grep -E '^        Plane\.tile\.label\.ts ' | tr -d '\000-\177')"
  [ "$leafbar" = "▍" ] &&
    pass "text: a small share still draws" ||
    fail "text: a small share still draws — got [$leafbar]"
  # The bucket row is the denominator every bar under it divides by, so it
  # carries none — a full column on every group would say only that a bucket is
  # all of itself. The interpunct is the row's own separator.
  bucketbar="$(printf '%s\n' "$text" | grep -E '^  source · ' | tr -d '\000-\177')"
  [ "$bucketbar" = "·" ] &&
    pass "text: the bucket row carries no bar" ||
    fail "text: the bucket row carries no bar — got [$bucketbar]"
  # The markdown fence is the same block, so the bars cross into the PR comment
  # unpainted — there they are the only visual encoding left.
  has "███████▋" "$md" "md: the fence carries the bars"

  # Each group is lifted off what precedes it, the first one included.
  case "$text" in
    *"touched"$'\n'$'\n'"  source · "*) pass "text: a blank line opens each group" ;;
    *) fail "text: a blank line opens each group" ;;
  esac
  # The group total is rendered on the same column grid as the rows it sums, so
  # a reader finds it directly above them and recognises it from the summary
  # table. A bare "+23 net" inline read as a fourth kind of number.
  has "source · 23 lines touched" "$text" "text: the group total heads its own rows"
  totals="$(printf '%s\n' "$text" | grep -E '^  source · ' | tr -s ' ' | sed 's/^ *//')"
  [ "$totals" = "source · 23 lines touched +23 ~0 -0 +23" ] &&
    pass "text: the group total repeats the summary row" ||
    fail "text: the group total repeats the summary row — got [$totals]"

  # And the rows at the group first level must add up to it. They are drawn
  # alike — same indent, same weight — which is a promise about arithmetic: a
  # module of three files and a file standing alone are both one term. Bolding
  # by kind instead of by depth broke this while still looking deliberate.
  lvl1=0
  for n in $(printf '%s\n' "$text" |
    awk '/^  source · /{g = 1; next} /^  (tests|config) · /{g = 0} g && /^    [^ ]/{print $NF}'); do
    lvl1=$((lvl1 + n))
  done
  [ "$lvl1" -eq 23 ] &&
    pass "text: the first-level rows sum to their group total" ||
    fail "text: the first-level rows sum to their group total — got $lvl1, want 23"

  # Ordering carries the whole point of the section: source before scaffolding,
  # and the heaviest entry first inside a group. A broken sort still reads as a
  # plausible list, so it has to be pinned.
  order="$(printf '%s\n' "$text" | grep -oE '^  (source|tests|config) · ' |
    awk '{print $1}' | tr '\n' ' ')"
  [ "$order" = "source tests config " ] &&
    pass "text: groups run source, tests, config" ||
    fail "text: groups run source, tests, config — got [$order]"

  first="$(printf '%s\n' "$text" | awk '/^  source · /{s = 1; next} s {print $1; exit}')"
  [ "$first" = "Plane" ] &&
    pass "text: the heaviest module leads its group" ||
    fail "text: the heaviest module leads its group — got [$first]"

  # One renderer, two settings: the markdown is the terminal report fenced. Only
  # colour and how many rows get dropped separate them, and this fixture is short
  # enough that neither applies — so the two blocks have to come out
  # byte-identical. That equality is what "one renderer" buys, and it is the
  # thing that silently rotted while there were two.
  fenced="$(printf '%s\n' "$md" |
    awk '/^```text$/{n++; next} /^```$/{if (n == 2) exit; next} n == 2')"
  plain="$(printf '%s\n' "$text" | awk '/ · [0-9]+ lines touched/{s = 1} s')"
  [ -n "$fenced" ] && pass "md: the fence carries the rollup" ||
    fail "md: the fence carries the rollup — empty"
  [ "$fenced" = "$plain" ] &&
    pass "md: the fence is the terminal rollup, verbatim" ||
    fail "md: the fence is the terminal rollup, verbatim"

  # --of measures a branch that is not checked out. The point of the flag is
  # that it answers about that branch and nothing else, so the assertions that
  # matter are the negative ones: none of the current checkout's files, and none
  # of its uncommitted work, may leak into the numbers.
  (
    cd "$tmp" || exit 1
    git checkout -q -b side main~1
    printf 'export const s = 1\nexport const s2 = 2\n' > Side.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m side
    git checkout -q main
    printf 'export const dirt = 1\n' > Dirty.ts
  )
  of="$(cd "$tmp" && bash "$script" --of side)"
  has "Side.ts" "$of" "--of: reports the named branch's files"
  case "$of" in
    *"Plane"*) fail "--of: leaked the checked-out branch's files" ;;
    *) pass "--of: ignores the checked-out branch" ;;
  esac
  case "$of" in
    *"Dirty.ts"*) fail "--of: leaked the checked-out branch's uncommitted work" ;;
    *) pass "--of: ignores the working tree it is not measuring" ;;
  esac
  has "…side" "$of" "--of: labels the range with the branch"
  # The flag parser takes them in any order, and refuses what it cannot honour.
  has "Side.ts" "$(cd "$tmp" && bash "$script" main~1 --of side --md)" \
    "--of: flags and the base parse in any order"
  (cd "$tmp" && bash "$script" --of nope > /dev/null 2>&1) &&
    fail "--of: rejects an unknown revision" ||
    pass "--of: rejects an unknown revision"

  # Weight is lines touched, not net: a rewrite is work. Ranking by net would
  # file this deletion below the one-line additions above it.
  heavy="$(mktemp -d)"
  (
    cd "$heavy" || exit 1
    git init -q . && git branch -M main
    for i in $(seq 40); do printf 'export const g%s = %s\n' "$i" "$i"; done > gone.ts
    printf 'export const k = 1\n' > kept.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m base
    rm gone.ts
    printf 'export const k = 1\nexport const k2 = 2\n' > kept.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m cut
  )
  cut="$(cd "$heavy" && bash "$script" main~1)"
  rm -rf "$heavy"
  case "$cut" in
    *'gone.ts'*'kept.ts'*) pass "text: the deletion outranks the addition" ;;
    *) fail "text: the deletion outranks the addition" ;;
  esac

  # The net net leaves out the modules the branch created, and only them. A new
  # file joining a family the base had is growth of that module, so it stays in;
  # a family with no file at the base is new, so it goes.
  grown="$(mktemp -d)"
  (
    cd "$grown" || exit 1
    git init -q . && git branch -M main
    printf 'export const p = 1\n' > Plane.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m base
    printf 'export const t = 1\nexport const t2 = 2\n' > Plane.tile.ts
    for i in $(seq 5); do printf 'export const w%s = %s\n' "$i" "$i"; done > Wing.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m grow
  )
  gtext="$(cd "$grown" && bash "$script" main~1)"
  gmd="$(cd "$grown" && bash "$script" --md main~1)"
  rm -rf "$grown"
  gsrc="$(printf '%s\n' "$gtext" | grep -E '^  source +\+' | tr -s ' ' | sed 's/^ *//')"
  [ "$gsrc" = "source +7 ~0 -0 +7 +2" ] &&
    pass "text: the net net leaves the new module out" ||
    fail "text: the net net leaves the new module out — got [$gsrc]"
  has "(+2 net net, new modules left out)" "$gmd" "md: the headline carries the net net"

  # A branch that only touched excluded files has a total and nothing to break
  # down, and both halves have to be said. This used to print "no changes" over a
  # diff the PR page counts at +30, which is the exact contradiction the total
  # now exists to close.
  prose="$(mktemp -d)"
  (
    cd "$prose" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    for i in $(seq 30); do printf 'prose %s\n' "$i"; done > README.md
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m docs
  )
  only="$(cd "$prose" && bash "$script" main~1)"
  onlymd="$(cd "$prose" && bash "$script" --md main~1)"
  rm -rf "$prose"
  has "1 file changed, 30 insertions(+) · as GitHub counts it" "$only" \
    "text: an all-excluded diff still reports its total"
  has "nothing counted" "$only" "text: and says nothing was counted"
  has "1 file changed, 30 insertions(+) · as GitHub counts it" "$onlymd" \
    "md: an all-excluded diff still reports its total"
  case "$only" in
    *"no changes"*) fail "text: an all-excluded diff read as no changes" ;;
    *) pass "text: an all-excluded diff is not 'no changes'" ;;
  esac

  # Depth is whatever the names carry — the rollup consumes one dot segment per
  # level and knows no ceiling. Two traps live here. Files whose segments are
  # identical (same name, different extension) group together at every level
  # forever, so the descent has to notice it consumed nothing and stop. And the
  # markdown used to cap at two levels because a table cell cannot be indented;
  # inside a fence it must not.
  deep="$(mktemp -d)"
  (
    cd "$deep" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    printf 'export const a = 1\n' > P.q.r.one.ts
    printf 'export const b = 1\n' > P.q.r.two.ts
    printf 'export const c = 1\n' > P.q.s.ts
    printf 'export const d = 1\n' > P.z.ts
    # Same segments, different extension: the pair that never splits.
    printf 'export const e = 1\n' > P.q.r.one.tsx
    # A chain: C holds only C.d, which holds only C.d.e. Three headers carrying
    # one subtotal say it once.
    printf 'export const f = 1\n' > C.d.e.one.ts
    printf 'export const g = 1\n' > C.d.e.two.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m deep
  )
  nest="$(cd "$deep" && bash "$script" --md main~1)"
  capped="$(cd "$deep" && bash "$script" --md --depth 2 main~1)"
  (cd "$deep" && bash "$script" --depth x main~1 > /dev/null 2>&1) &&
    depth_rejects=0 || depth_rejects=1
  rm -rf "$deep"
  for want in '    P ' '      P.q ' '        P.q.r ' '          P.q.r.one ' \
    '            P.q.r.one.ts '; do
    case "$nest" in
      *"$want"*) pass "md: nests at [${want# }]" ;;
      *) fail "md: nests at [${want# }]" ;;
    esac
  done
  # Both members of the unsplittable pair are listed under the last segment they
  # share, at the same depth, rather than recursed on until the stack gives out.
  twins="$(printf '%s\n' "$nest" | debar | grep -cE '^            P\.q\.r\.one\.tsx? +\+')"
  [ "$twins" = "2" ] &&
    pass "md: identical segments stop the descent and list their files" ||
    fail "md: identical segments stop the descent and list their files — got $twins rows"

  # The chain collapses: one header at the first level, naming the deepest link,
  # and no intermediate row repeating its numbers.
  # --depth caps the descent. At 2 the fourth level cannot exist, and the rows
  # that would have nested there are listed flat under the last level that fits.
  case "$capped" in
    *'          P.q.r.one '*) fail "--depth: 2 still nested a fourth level" ;;
    *) pass "--depth: caps the descent" ;;
  esac
  has "        P.q.r.one.ts " "$capped" "--depth: the capped rows list flat"
  [ "$depth_rejects" = "1" ] &&
    pass "--depth: rejects what is not a whole number" ||
    fail "--depth: rejects what is not a whole number"

  # A machine without cloc, or without node, still gets the number it came for:
  # the total is pure git. What it must not do is fail, or say nothing about why
  # the breakdown vanished.
  #
  # Each shim is a PATH built one tool at a time. Filtering the real PATH by
  # directory cannot separate two tools that share one — here node and cloc sit
  # in the same bin. Its own fixture, too: a repo left dirty by an earlier case
  # would send the run down the working-tree snapshot and measure something else.
  shim() {
    local dir tool
    dir="$(mktemp -d)"
    for tool in bash git dirname mktemp "$@"; do
      ln -s "$(command -v "$tool")" "$dir/$tool"
    done
    printf '%s' "$dir"
  }
  bare="$(mktemp -d)"
  (
    cd "$bare" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    for i in $(seq 30); do printf 'export const a%s = %s\n' "$i" "$i"; done > App.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m work
  )
  nocloc_bin="$(shim node)"
  nonode_bin="$(shim cloc)"
  nocloc="$(cd "$bare" && PATH="$nocloc_bin" bash "$script" main~1)"
  nonode="$(cd "$bare" && PATH="$nonode_bin" bash "$script" main~1)"
  has "1 file changed, 30 insertions(+)" "$nocloc" "no cloc: the total still prints"
  has "cloc not installed" "$nocloc" "no cloc: it says which tool is missing"
  has "brew install cloc" "$nocloc" "no cloc: and how to get it"
  has "1 file changed, 30 insertions(+)" "$nonode" "no node: the total still prints"
  has "node not installed" "$nonode" "no node: it says which tool is missing"

  # cloc can also be present and still buy nothing: it fails outright, or it
  # exits 0 having printed something JSON.parse cannot read — or nothing at all.
  # Each of those used to take the whole script down under `set -e`: a non-zero
  # exit and not one line of output, when the headline is pure git and was
  # already in hand. The contract is the missing-tool one — exit 0, print the
  # total, and say which leg did not run. These runs only read the bare fixture,
  # so it serves again; the shim swaps its cloc between runs. The captures drop
  # stderr because the diagnostics (node's JSON.parse stack among them) belong
  # there and are not what these assertions read.
  # rm joins the shim because these runs, unlike the two above, get past the
  # missing-tool check and register scratch files — the EXIT trap removes them.
  badcloc_bin="$(shim node rm)"
  printf '#!/bin/sh\nexit 3\n' > "$badcloc_bin/cloc"
  chmod +x "$badcloc_bin/cloc"
  failcloc="$(cd "$bare" && PATH="$badcloc_bin" bash "$script" main~1 2> /dev/null)"
  failcloc_status=$?
  printf '#!/bin/sh\necho not json at all\n' > "$badcloc_bin/cloc"
  garbage="$(cd "$bare" && PATH="$badcloc_bin" bash "$script" main~1 2> /dev/null)"
  garbage_status=$?
  printf '#!/bin/sh\nexit 0\n' > "$badcloc_bin/cloc"
  emptycloc="$(cd "$bare" && PATH="$badcloc_bin" bash "$script" main~1 2> /dev/null)"
  emptycloc_status=$?
  rm -rf "$nocloc_bin" "$nonode_bin" "$badcloc_bin" "$bare"

  # The exit status is asserted here and nowhere else in this file: the bug this
  # guards against IS a non-zero death, which every `has` above would read only
  # as missing output.
  [ "$failcloc_status" = "0" ] &&
    pass "cloc fails: the run still exits 0" ||
    fail "cloc fails: the run still exits 0 — got $failcloc_status"
  has "1 file changed, 30 insertions(+)" "$failcloc" "cloc fails: the total still prints"
  has "cloc failed" "$failcloc" "cloc fails: the note names what broke"
  has "exit 3" "$failcloc" "cloc fails: and carries the exit code"
  [ "$garbage_status" = "0" ] &&
    pass "cloc garbage: the run still exits 0" ||
    fail "cloc garbage: the run still exits 0 — got $garbage_status"
  has "1 file changed, 30 insertions(+)" "$garbage" "cloc garbage: the total still prints"
  has "no parsable output" "$garbage" "cloc garbage: the note says the output was unreadable"
  has "skipping the breakdown" "$garbage" "cloc garbage: and that the breakdown was skipped"
  [ "$emptycloc_status" = "0" ] &&
    pass "cloc empty: the run still exits 0" ||
    fail "cloc empty: the run still exits 0 — got $emptycloc_status"
  has "1 file changed, 30 insertions(+)" "$emptycloc" "cloc empty: the total still prints"
  has "no parsable output" "$emptycloc" "cloc empty: the note says the output was unreadable"

  # A repo says what else is not product code in `branchstat.json` at its root,
  # and the patterns have to reach both dialects: git's, or the total disagrees
  # with the buckets, and cloc's, or the breakdown counts what the repo disowned.
  cfg="$(mktemp -d)"
  (
    cd "$cfg" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    mkdir -p generated
    printf '{ "exclude": ["generated/"] }\n' > branchstat.json
    for i in $(seq 30); do printf 'export const g%s = %s\n' "$i" "$i"; done > generated/api.ts
    printf 'export const a = 1\n' > App.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m gen
  )
  cfgout="$(cd "$cfg" && bash "$script" main~1)"
  rm -rf "$cfg"
  has "App.ts" "$cfgout" "config: the repo's own code still counts"
  case "$cfgout" in
    *'generated/api.ts'*) fail "config: an excluded tree reached the breakdown" ;;
    *) pass "config: branchstat.json keeps a tree out of the breakdown" ;;
  esac
  has "32 insertions" "$cfgout" "config: the total still counts what it excluded"

  chain="$(printf '%s\n' "$nest" | debar | grep -cE '^    C\.d\.e +\+')"
  links="$(printf '%s\n' "$nest" | debar | grep -cE '^ +C(\.d)? +\+')"
  [ "$chain" = "1" ] && [ "$links" = "0" ] &&
    pass "md: a chain of one-child groups collapses onto its last link" ||
    fail "md: a chain of one-child groups collapses onto its last link — got $chain headers, $links links"

  # An inherited GIT_DIR wins over the cwd, and over `git -C` too, so every git
  # call in the script would answer about the repository it names instead of the
  # one the caller stands in. A git hook exports it, which is exactly how a local
  # /branchstat run gets one. Nothing fails when it happens: the base is resolved
  # in the wrong repository, and the report describes a branch nobody has, with
  # confidence.
  #
  # Two repos with nothing in common, so the wrong answer cannot look like the
  # right one: `main~1` here is an empty commit, while over there it holds a file
  # this repo has never seen. Unscrubbed, that file is reported as a deletion and
  # the total climbs to 2 files / 37 lines.
  hooked="$(mktemp -d)"
  elsewhere="$(mktemp -d)"
  (
    cd "$hooked" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    for i in $(seq 30); do printf 'export const h%s = %s\n' "$i" "$i"; done > Hooked.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m work
  )
  (
    cd "$elsewhere" || exit 1
    git init -q . && git branch -M main
    for i in $(seq 7); do printf 'export const e%s = %s\n' "$i" "$i"; done > Elsewhere.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m base
    printf 'export const m = 1\n' > More.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m more
  )
  # Set on the command alone, so it reaches this run and nothing after it: a
  # GIT_DIR that outlived this case would send every case below at the wrong
  # repository too, whether or not this one passed.
  hookout="$(cd "$hooked" && GIT_DIR="$elsewhere/.git" bash "$script" main~1)"
  rm -rf "$hooked" "$elsewhere"
  has "Hooked.ts" "$hookout" "GIT_DIR: reports the repo the caller stands in"
  has "1 file changed, 30 insertions(+) · as GitHub counts it" "$hookout" \
    "GIT_DIR: the base is resolved in that repo, not the one GIT_DIR names"
  case "$hookout" in
    *'Elsewhere.ts'*) fail "GIT_DIR: reported a file only the GIT_DIR repo has" ;;
    *) pass "GIT_DIR: an inherited GIT_DIR cannot redirect the report" ;;
  esac
  # The PR's base branch is a name on the remote, so `origin/<base>` is the ref
  # that reads it. The local branch of that name only shares the name, and
  # nothing keeps it current: in a worktree it is the main checkout's, and can
  # sit any number of commits behind. Resolving to it reported already-merged
  # commits as the branch's own — silently, the same way a wrong GIT_DIR does.
  #
  # `gh` is shimmed rather than left absent: with no answer from it the run
  # never reaches this rule at all, falling through to origin/HEAD, which is
  # right here and would assert nothing. The shim echoes whatever base the case
  # under test wants, standing in for `gh pr view --json baseRefName`.
  ghbin="$(mktemp -d)"
  printf '#!/bin/sh\nprintf "%%s\\n" "$BRANCHSTAT_TEST_BASE"\n' > "$ghbin/gh"
  chmod +x "$ghbin/gh"

  # Stale local ref, remote up to date. Merged.ts is on origin/main and not on
  # the local main, so the two bases cannot produce the same report: against
  # origin/main the branch is Feat.ts alone, against the stale main it also
  # claims a commit it merely inherited.
  origin_repo="$(mktemp -d)"
  work="$(mktemp -d)"
  (
    cd "$origin_repo" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    for i in $(seq 30); do printf 'export const m%s = %s\n' "$i" "$i"; done > Merged.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m merged
  )
  git clone -q "$origin_repo" "$work"
  (
    cd "$work" || exit 1
    git checkout -q -b feat
    printf 'export const f = 1\nexport const f2 = 2\n' > Feat.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m feat
    # What a worktree's `main` looks like: left where it was, while the remote
    # moved on.
    git branch -f main main~1
  )
  stale="$(cd "$work" && PATH="$ghbin:$PATH" BRANCHSTAT_TEST_BASE=main bash "$script")"
  rm -rf "$origin_repo" "$work"
  has "Feat.ts" "$stale" "stale base: reports the branch's own work"
  case "$stale" in
    *'Merged.ts'*) fail "stale base: resolved to the out-of-date local ref" ;;
    *) pass "stale base: the PR base reads as origin/<base>" ;;
  esac
  has "1 file changed, 2 insertions(+) · as GitHub counts it" "$stale" \
    "stale base: the total is the branch's, not the local ref's backlog"

  # And the local ref is still the answer where no remote-tracking ref exists: a
  # PR stacked on a parent branch that was never pushed, or a repo with no
  # remote at all. Losing that fallback lands on `main` and counts the parent's
  # work as the child's.
  stacked_repo="$(mktemp -d)"
  (
    cd "$stacked_repo" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    git checkout -q -b parent
    for i in $(seq 30); do printf 'export const p%s = %s\n' "$i" "$i"; done > Parent.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m parent
    git checkout -q -b child
    printf 'export const c = 1\nexport const c2 = 2\n' > Child.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m child
  )
  stacked="$(cd "$stacked_repo" && PATH="$ghbin:$PATH" BRANCHSTAT_TEST_BASE=parent bash "$script")"
  rm -rf "$stacked_repo" "$ghbin"
  has "Child.ts" "$stacked" "local base: reports the branch's own work"
  case "$stacked" in
    *'Parent.ts'*) fail "local base: an unpushed parent branch stopped resolving" ;;
    *) pass "local base: a base with no remote-tracking ref falls back to the local one" ;;
  esac
  has "1 file changed, 2 insertions(+) · as GitHub counts it" "$stacked" \
    "local base: the total is measured from the parent branch"

  # ── rollup: "dir" + custom buckets + net net + init scan ────────────────────
  dir_wrap="$(mktemp -d)"
  printf '{ "config": ["*.gradle"] }\n' > "$dir_wrap/branchstat.json"
  dir_repo="$dir_wrap/repo"
  mkdir -p "$dir_repo"
  (
    cd "$dir_repo" || exit 1
    git init -q . && git branch -M main
    mkdir -p mobile/android/app/src/main/java/dev/pmndre/pine src/daemon
    printf 'fun old() {}\n' > mobile/android/app/src/main/java/dev/pmndre/pine/MainActivity.kt
    printf 'export const base = 1\n' > src/daemon/routes.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m base

    cat > branchstat.json <<'EOF'
{
  "rollup": "dir",
  "tests": ["*Test.kt", "*Tests.swift"],
  "config": ["*.gradle", "*.plist"]
}
EOF
    mkdir -p mobile/ios/App/App mobile/core/src/test/kotlin
    for i in $(seq 10); do printf 'fun a%s() {}\n' "$i"; done >> mobile/android/app/src/main/java/dev/pmndre/pine/MainActivity.kt
    for i in $(seq 5); do printf 'fun b%s() {}\n' "$i"; done > mobile/android/app/src/main/java/dev/pmndre/pine/LibWebRtc.kt
    for i in $(seq 6); do printf 'let s%s = %s\n' "$i" "$i"; done > mobile/ios/App/App/PushCrypto.swift
    printf 'fun testPush() {}\n' > mobile/core/src/test/kotlin/PushCryptoTest.kt
    printf 'plugins { id("app") }\n' > mobile/android/app/build.gradle
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m feat
  )

  # --classify automatically picks up repo branchstat.json
  auto_cls="$(cd "$dir_repo" && echo mobile/core/src/test/kotlin/PushCryptoTest.kt | bash "$script" --classify)"
  [ "$auto_cls" = "tests mobile/core/src/test/kotlin/PushCryptoTest.kt" ] &&
    pass "--classify: auto-loads repo branchstat.json" ||
    fail "--classify: auto-loads repo branchstat.json — got [$auto_cls]"

  dir_out="$(cd "$dir_repo" && bash "$script" main~1)"
  has "mobile" "$dir_out" "rollup dir: groups mobile/android and mobile/ios under mobile"
  has "MainActivity.kt" "$dir_out" "rollup dir: lists kotlin source files"
  has "PushCryptoTest.kt" "$dir_out" "rollup dir: buckets kotlin tests under tests"
  has "build.gradle" "$dir_out" "rollup dir: buckets gradle under config"
  # 10 lines added in existing MainActivity.kt (net net = +10); 5 lines in brand-new LibWebRtc.kt (same existing dir) and 6 lines in brand-new ios dir are both excluded from net net
  has "+21        +10" "$dir_out" "rollup dir: net net excludes newly created files even in existing dirs"
  dir_md="$(cd "$dir_repo" && bash "$script" --md main~1)"
  has "(+10 net net, new files left out)" "$dir_md" "rollup dir md: headline says new files left out"
  has "leaves out the files the branch created" "$dir_md" "rollup dir md: footer says files"

  # init scan reports repo root, parent branchstat.json candidate, rollup hint, suspects, and dead local globs
  init_out="$(cd "$dir_repo" && bash "$script" init)"
  has "[branchstat init]" "$init_out" "init: emits header"
  has "Rollup hint: \"dir\"" "$init_out" "init: suggests dir rollup for folder-structured repo"
  has ".." "$init_out" "init: detects parent branchstat.json candidate"
  has "Unmatched local globs (2 matching 0 tracked files):" "$init_out" \
    "init: reports unmatched local globs count"
  has "tests: *Tests.swift" "$init_out" "init: flags unmatched local tests glob"
  has "config: *.plist" "$init_out" "init: flags unmatched local config glob"
  case "$init_out" in
    *'tests: *Test.kt'*) fail "init: live local glob falsely flagged as unmatched" ;;
    *) pass "init: live local globs are not flagged as unmatched" ;;
  esac

  # inherited globs from `extends` are not flagged as unmatched local globs
  ext_wrap="$(mktemp -d)"
  printf '{ "exclude": ["never-here/"], "config": ["*.gradle"] }\n' > "$ext_wrap/branchstat.json"
  ext_repo="$ext_wrap/child"
  mkdir -p "$ext_repo"
  (
    cd "$ext_repo" || exit 1
    git init -q . && git branch -M main
    printf '{ "extends": "..", "config": ["*.plist"] }\n' > branchstat.json
    printf 'export const a = 1\n' > app.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m init
  )
  ext_init="$(cd "$ext_repo" && bash "$script" init)"
  has "Unmatched local globs (1 matching 0 tracked files):" "$ext_init" \
    "init: counts only local unmatched globs when extends is used"
  has "config: *.plist" "$ext_init" "init: flags local unmatched glob with extends"
  case "$ext_init" in
    *'never-here/'*|*'*.gradle'*) fail "init: inherited extends globs falsely flagged as unmatched local globs" ;;
    *) pass "init: inherited extends globs are not flagged as dead local globs" ;;
  esac
  rm -rf "$ext_wrap"

  # defaults: false with empty excludes still runs cloc cleanly
  empty_ex="$(mktemp -d)"
  (
    cd "$empty_ex" || exit 1
    git init -q . && git branch -M main
    git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
    printf '{ "defaults": false }\n' > branchstat.json
    printf 'export const x = 1\n' > app.ts
    git add -A && git -c user.email=t@t -c user.name=t commit -q -m work
  )
  empty_out="$(cd "$empty_ex" && bash "$script" main~1)"
  has "app.ts" "$empty_out" "defaults:false with no excludes runs cloc cleanly"
  rm -rf "$dir_wrap" "$empty_ex"

else
  echo "  (cloc absent — renderer smoke tests skipped)"
fi

[ "$fails" -eq 0 ] && echo "branchstat ✓" || { echo "$fails failed ✗"; exit 1; }
