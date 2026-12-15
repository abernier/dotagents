#!/usr/bin/env bash
# branchstat.sh — net diff overview of the current branch vs its base.
#
# Usage: bash branchstat.sh [base]            # or the /branchstat skill
#        bash branchstat.sh --md [base]       # markdown, for a PR comment
#        bash branchstat.sh --of <branch>     # measure a branch other than this one
#        bash branchstat.sh --depth <n>       # cap the module rollup (default 5)
#        bash branchstat.sh --classify        # paths on stdin → "<bucket> <path>"
#        bash branchstat.sh --config <path>   # explicit branchstat.json (or dir)
#        bash branchstat.sh --no-config       # ignore repo branchstat.json
#        bash branchstat.sh init              # read-only repo scan for /branchstat init
#
# It runs against whatever repo the caller stands in — nothing here is specific
# to one project or language, and it lives outside all of them, as a user-level
# skill. It needs nothing from the repo it measures: no node_modules, no install
# step. Requirements degrade rather than fail: git alone prints the headline
# total, cloc and node (≥ 22.6, or `tsx` through npx) buy the breakdown under
# it; without cloc the total still prints and says so. The markdown footer's
# "reproduce locally" line names `/branchstat`; $BRANCHSTAT_REPRO overrides it,
# for a caller whose readers reach the report some other way.
#
# Base resolution: explicit arg > the PR's own base branch > origin/HEAD > main.
# The PR base comes from `gh pr view --json baseRefName` — for the checked-out
# branch when none is named, for the branch named with --of otherwise.
#
# The tip is the working tree, untracked files included — the range reads
# "…worktree" when there is uncommitted work, a short SHA when there isn't. With
# --of it is the named branch as committed: it is not checked out here, so it has
# no working tree of its own.
#
# Per-repository configuration lives in `branchstat.json` at the repo root:
#
#   {
#     "extends": "../..",
#     "defaults": true,
#     "rollup": "dot",
#     "exclude": ["baseline/results/", "*.pbxproj"],
#     "tests": ["*Test.kt", "*Tests.swift", "androidTest/"],
#     "config": ["*.gradle", "*.plist", "AndroidManifest.xml"],
#     "source": ["scripts/"]
#   }
#
# Built-in defaults are universal and language-agnostic. All pattern fields use
# one glob syntax: trailing `/` for directories (`dir/`, `/root-only/`), bare
# patterns for basenames (`*Test.kt`, `*.gradle`), patterns with `/` for
# repo-relative paths (`.claude/*.json`, `**/res/xml/*.xml`). `extends` accepts
# a file path or a directory (resolving `<dir>/branchstat.json`), string or array.
# Precedence: `exclude` > `source` > `tests` > `config` > `source` (fallback).
set -euo pipefail

# Git reads GIT_DIR and friends out of the environment and lets them win over
# `cwd` — and over `-C`, so no git call below can defend itself against one. A
# git hook exports them, which is how a local /branchstat run inherits one, and
# then `ROOT_DIR`, the base and the range are all read out of the hook's
# repository instead of the one the caller stands in. Drop them here, before
# anything resolves a repo.
# shellcheck disable=SC2046  # intentional word-splitting of the var-name list
unset $(git rev-parse --local-env-vars)

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPORT_TS="$SCRIPT_DIR/branchstat.report.mts"

node_strips_types=""

# Whether this machine can run the report at all: Node that strips types, or a
# `tsx` to hand it to.
have_node() {
  command -v node > /dev/null || command -v npx > /dev/null
}

report_ts() {
  if [ -z "$node_strips_types" ]; then
    if node --disable-warning=ExperimentalWarning --experimental-strip-types \
      -e '' > /dev/null 2>&1; then
      node_strips_types=yes
    else
      node_strips_types=no
    fi
  fi
  if [ "$node_strips_types" = yes ]; then
    node --disable-warning=ExperimentalWarning --experimental-strip-types \
      "$REPORT_TS" "$@"
  else
    npx --yes tsx "$REPORT_TS" "$@"
  fi
}

# Append the footer a PR comment carries: what the numbers describe, and how to
# get them again. Under GitHub Actions the commit and the run become links; run
# locally, the short SHA stands on its own.
emit_footer() {
  local comment_file="$1" repro_cmd="$2" rev_label="$3" subject_rev="${4:-HEAD}"
  [ -f "$comment_file" ] || return 0

  local sha_short sha_full sha_md run_md=""
  sha_short="$(git rev-parse --short "$subject_rev")"
  sha_full="$(git rev-parse "$subject_rev")"
  sha_md="\`${sha_short}\`"
  if [ -n "${GITHUB_SERVER_URL:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
    sha_md="[\`${sha_short}\`](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/commit/${sha_full})"
    if [ -n "${GITHUB_RUN_ID:-}" ]; then
      run_md=" — [view run](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID})"
    fi
  fi

  {
    echo ""
    echo "---"
    echo ""
    echo "<sub>Reproduce locally with \`${repro_cmd}\`.</sub>"
    echo ""
    if [ -z "$rev_label" ] || [ "$rev_label" = "$sha_short" ]; then
      echo "<sub>Data for ${sha_md}${run_md}.</sub>"
    else
      echo "<sub>Data for \`${rev_label}\`, on top of ${sha_md}${run_md}.</sub>"
    fi
  } >> "$comment_file"
}

render=text
tip_rev=""
base_arg=""
classify=0
init_mode=0
config_arg=""
no_config=0
# How deep the rollup may go, and so the most stops its grey ramp could need.
# This is the only place it is written: the report takes it as a required flag
# rather than carrying a default of its own that could drift from this one.
maxdepth=5

if [ "${1:-}" = "init" ]; then
  init_mode=1
  shift
fi

while [ $# -gt 0 ]; do
  case "$1" in
    --md) render=md ;;
    --classify) classify=1 ;;
    --no-config) no_config=1 ;;
    --config)
      shift
      config_arg="${1:-}"
      [ -n "$config_arg" ] || { echo "branchstat: --config needs a path" >&2; exit 2; }
      ;;
    --config=*) config_arg="${1#--config=}" ;;
    --of)
      shift
      tip_rev="${1:-}"
      [ -n "$tip_rev" ] || { echo "branchstat: --of needs a branch" >&2; exit 2; }
      ;;
    --of=*) tip_rev="${1#--of=}" ;;
    --depth)
      shift
      maxdepth="${1:-}"
      ;;
    --depth=*) maxdepth="${1#--depth=}" ;;
    -*) echo "branchstat: unknown option $1" >&2; exit 2 ;;
    *) base_arg="$1" ;;
  esac
  shift
done

resolve_config_args() {
  local root="${1:-}"
  config_args=()
  if [ "$no_config" = 1 ]; then
    return 0
  fi
  if [ -n "$config_arg" ]; then
    config_args=(--config "$config_arg")
  elif [ -n "$root" ] && [ -f "$root/branchstat.json" ]; then
    config_args=(--config "$root/branchstat.json")
  fi
}

# `init` prints a read-only inventory of tracked files, existing/parent configs,
# rollup hint and suspect source files so `/branchstat init` can author or
# update `branchstat.json` and verify it with `--classify`.
if [ "$init_mode" = 1 ]; then
  if ! have_node; then
    echo "branchstat: init needs node" >&2
    exit 2
  fi
  ROOT_DIR="$(git rev-parse --show-toplevel)"
  resolve_config_args "$ROOT_DIR"
  git -C "$ROOT_DIR" ls-files | \
    report_ts --init-scan --root "$ROOT_DIR" "${config_args[@]+"${config_args[@]}"}"
  exit 0
fi

# --classify exposes the bucketing on its own, honouring the repo's
# `branchstat.json` (unless `--no-config` is passed) or an explicit `--config`.
if [ "$classify" = 1 ]; then
  if ! have_node; then
    echo "branchstat: --classify needs node" >&2
    exit 2
  fi
  classify_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  resolve_config_args "$classify_root"
  report_ts --classify "${config_args[@]+"${config_args[@]}"}"
  exit 0
fi

if [ -n "$tip_rev" ] && ! git rev-parse --verify --quiet "$tip_rev" > /dev/null; then
  echo "branchstat: unknown revision $tip_rev" >&2
  exit 2
fi

case "$maxdepth" in
  '' | *[!0-9]*) echo "branchstat: --depth wants a whole number" >&2; exit 2 ;;
esac
[ "$maxdepth" -ge 1 ] || { echo "branchstat: --depth wants at least 1" >&2; exit 2; }

title='## Branch size — net diff by bucket'

# Everything below reads the repo as a whole: the `-- .` pathspec and cloc's
# scan only agree at the top level, and the footer has to resolve HEAD in the
# same repo the tip came from.
ROOT_DIR="$(git rev-parse --show-toplevel)"
cd "$ROOT_DIR"
resolve_config_args "$ROOT_DIR"

# One trap for every scratch file the run creates.
scratch=()
cleanup() {
  [ ${#scratch[@]} -gt 0 ] && rm -f "${scratch[@]}"
  return 0
}
trap cleanup EXIT

# Colour only when a human is watching: a pipe, a CI log or NO_COLOR gets none.
colour=0
if [ "$render" = text ] && [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  colour=16
  [ "$(tput colors 2> /dev/null || echo 0)" -ge 256 ] && colour=256
fi

base_branch() {
  if [ -n "$base_arg" ]; then
    echo "$base_arg"
    return
  fi
  local parent cand
  if [ -n "$tip_rev" ]; then
    parent="$(gh pr view "$tip_rev" --json baseRefName --jq .baseRefName 2>/dev/null || true)"
  else
    parent="$(gh pr view --json baseRefName --jq .baseRefName 2>/dev/null || true)"
  fi
  if [ -n "$parent" ]; then
    for cand in "origin/$parent" "$parent"; do
      if git rev-parse --verify --quiet "$cand" > /dev/null; then
        echo "$cand"
        return
      fi
    done
  fi
  git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null && return
  echo main
}

base="$(base_branch)"
merge_base="$(git merge-base "$base" "${tip_rev:-HEAD}")"

tip=HEAD
tip_label="$(git rev-parse --short HEAD)"
if [ -n "$tip_rev" ]; then
  tip="$tip_rev"
  tip_label="$tip_rev"
elif [ -n "$(git status --porcelain)" ]; then
  scratch_index="$(mktemp)"
  scratch+=("$scratch_index")
  GIT_INDEX_FILE="$scratch_index" git read-tree HEAD
  GIT_INDEX_FILE="$scratch_index" git -c advice.addEmbeddedRepo=false \
    add -A ":(top)" ":(exclude).claude/worktrees"
  tip="$(git commit-tree "$(GIT_INDEX_FILE="$scratch_index" git write-tree)" \
    -p HEAD -m 'branchstat: working tree snapshot')"
  tip_label=worktree
fi

# Fallback excludes used only when Node is absent (so the missing-node path
# still prints the git headline total cleanly). When Node is present, the TS
# half resolves `defaults` + recursive `extends` as the single source of truth.
FALLBACK_EXCLUDES=(
  '*.lock' '*-lock.*'
  '*.md' '*.mdx' 'docs/' '.changeset/'
  'dist/' 'build/' 'coverage/' 'vendor/'
  'public/' 'assets/' 'fixtures/' '__snapshots__/'
  '.claude/worktrees/'
)

excludes=()
if have_node; then
  resolved_excludes="$(report_ts --print-excludes "${config_args[@]+"${config_args[@]}"}")"
  while IFS= read -r pattern; do
    [ -n "$pattern" ] && excludes+=("$pattern")
  done <<< "$resolved_excludes"
else
  excludes=("${FALLBACK_EXCLUDES[@]}")
fi

# One glob body in the regex dialect cloc reads. Everything outside a small safe
# set is escaped; `**/` matches zero or more directories, `**` matches anything,
# and `*` widens to a run of anything but a slash.
to_regex() {
  local p="$1" out="" c i=0 len=${#1}
  while [ "$i" -lt "$len" ]; do
    if [ "${p:i:3}" = "**/" ]; then
      out+='(.+/)?'
      i=$((i + 3))
    elif [ "${p:i:2}" = "**" ]; then
      out+='.*'
      i=$((i + 2))
    else
      c="${p:i:1}"
      case "$c" in
        '*') out+='[^/]*' ;;
        [A-Za-z0-9_/-]) out+="$c" ;;
        *) out+="\\$c" ;;
      esac
      i=$((i + 1))
    fi
  done
  printf '%s' "$out"
}

pathspecs=()
cloc_dirs=()
cloc_files=()
for pattern in "${excludes[@]+"${excludes[@]}"}"; do
  p="${pattern#./}"
  case "$p" in
    */)
      dir="${p%/}"
      case "$dir" in
        /*)
          dir="${dir#/}"
          pathspecs+=(":(exclude)$dir")
          cloc_dirs+=("^$(to_regex "$dir")(/|\$)")
          ;;
        '**/'*)
          dir="${dir#**/}"
          pathspecs+=(":(exclude)$dir" ":(exclude)*/$dir/*")
          cloc_dirs+=("(^|/)$(to_regex "$dir")(/|\$)")
          ;;
        *)
          pathspecs+=(":(exclude)$dir" ":(exclude)*/$dir/*")
          cloc_dirs+=("(^|/)$(to_regex "$dir")(/|\$)")
          ;;
      esac
      ;;
    '**/'*)
      rest="${p#**/}"
      pathspecs+=(":(exclude)$rest" ":(exclude)*/$rest")
      cloc_files+=("(^|/)$(to_regex "$rest")\$")
      ;;
    /*)
      raw="${p#/}"
      pathspecs+=(":(exclude)$raw")
      cloc_files+=("^$(to_regex "$raw")\$")
      ;;
    */*)
      pathspecs+=(":(exclude)$p")
      cloc_files+=("^$(to_regex "$p")\$")
      ;;
    *)
      pathspecs+=(":(exclude)$p" ":(exclude)*/$p")
      cloc_files+=("(^|/)$(to_regex "$p")\$")
      ;;
  esac
done

join_alt() { local IFS='|'; printf '%s' "$*"; }
cloc_filter_args=()
if [ "${#cloc_dirs[@]}" -gt 0 ]; then
  cloc_filter_args+=("--not-match-d=$(join_alt "${cloc_dirs[@]}")")
fi
if [ "${#cloc_files[@]}" -gt 0 ]; then
  cloc_filter_args+=("--not-match-f=$(join_alt "${cloc_files[@]}")")
fi

range="$(git rev-parse --short "$merge_base")…$tip_label"

stat="$(git diff --shortstat "$merge_base".."$tip")"
stat="${stat# }"
if [ -n "$stat" ]; then
  stat="$stat · as GitHub counts it"
fi

counted="$(git diff --shortstat -w --ignore-blank-lines -M -C \
  --diff-algorithm=histogram "$merge_base".."$tip" -- . "${pathspecs[@]+"${pathspecs[@]}"}")"

if [ -z "$stat" ]; then
  if [ "$render" = md ]; then
    printf '%s\n\n%s\n' "$title" "No changes against \`$base\`."
  else
    printf 'vs %s (%s)\n  no changes\n' "$base" "$range"
  fi
  exit 0
fi

if [ -z "$counted" ]; then
  if [ "$render" = md ]; then
    printf '%s\n\n`%s` → `%s` · %s\n\n%s\n' "$title" "$base" "$tip_label" \
      "$stat" "_Nothing counted — every changed file is excluded from the breakdown._"
  else
    printf 'vs %s (%s)\n %s\n  nothing counted — every changed file is excluded\n' \
      "$base" "$range" "$stat"
  fi
  exit 0
fi

missing=""
command -v cloc > /dev/null || missing="cloc"
if [ -z "$missing" ] && ! have_node; then
  missing="node"
fi
if [ -n "$missing" ]; then
  install="brew install $missing"
  [ "$missing" = cloc ] && install="brew install cloc · apt-get install cloc · npx cloc"
  if [ "$render" = md ]; then
    printf '%s\n\n`%s` → `%s` · %s\n\n_%s is not installed — no bucket breakdown (`%s`)._\n' \
      "$title" "$base" "$tip_label" "$stat" "$missing" "$install"
  else
    printf 'vs %s (%s)\n %s\n(%s not installed — skipping the breakdown: %s)\n' \
      "$base" "$range" "$stat" "$missing" "$install"
  fi
  exit 0
fi

skip_breakdown() {
  local reason="$1"
  if [ "$render" = md ]; then
    printf '%s\n\n`%s` → `%s` · %s\n\n_%s — no bucket breakdown._\n' \
      "$title" "$base" "$tip_label" "$stat" "$reason"
  else
    printf 'vs %s (%s)\n %s\n(%s — skipping the breakdown)\n' \
      "$base" "$range" "$stat" "$reason"
  fi
  exit 0
}

limit=8
if [ "$render" = md ]; then
  limit=9999
fi

report="$(mktemp)"
scratch+=("$report")
cloc_json="$(mktemp)"
scratch+=("$cloc_json")
cloc_status=0
cloc --git --diff "$merge_base" "$tip" --quiet --json --fullpath --by-file \
  "${cloc_filter_args[@]+"${cloc_filter_args[@]}"}" \
  > "$cloc_json" || cloc_status=$?
if [ "$cloc_status" -ne 0 ]; then
  skip_breakdown "cloc failed (exit $cloc_status)"
fi

base_tree="$(mktemp)"
scratch+=("$base_tree")
git ls-tree -r --name-only "$merge_base" > "$base_tree"

if ! report_ts --render "$render" --title "$title" --base "$base" --range "$range" \
  --tip "$tip_label" --stat "$stat" --colour "$colour" \
  --limit "$limit" --maxdepth "$maxdepth" --base-tree "$base_tree" \
  "${config_args[@]+"${config_args[@]}"}" \
  < "$cloc_json" > "$report"; then
  skip_breakdown "cloc produced no parsable output"
fi

if [ "$render" = md ]; then
  repro="/branchstat${tip_rev:+ --of $tip_rev} $base"
  repro="${BRANCHSTAT_REPRO:-$repro}"
  footer_label="$tip_label"
  if [ -n "$tip_rev" ]; then
    footer_label=""
  fi
  emit_footer "$report" "$repro" "$footer_label" "${tip_rev:-HEAD}"
fi
cat "$report"
