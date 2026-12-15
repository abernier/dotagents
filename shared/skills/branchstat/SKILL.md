---
codex-adapter: true
name: branchstat
description: Net diff of the current branch vs its base, bucketed and rolled up by module — how much the branch grew and which module took the charge. Use mid-branch or before a merge, when the user types /branchstat or /branchstat init, or asks how big a branch is or where its weight sits.
argument-hint: "[init | base] [--md] [--of <branch>] [--depth <n>]"
allowed-tools:
  - Bash(bash ${CLAUDE_SKILL_DIR}/branchstat.sh)
  - Bash(bash ${CLAUDE_SKILL_DIR}/branchstat.sh *)
---

!`bash ${CLAUDE_SKILL_DIR}/branchstat.sh $ARGUMENTS`

## Report mode (default)

When the output above is a branch report (does not start with `[branchstat init]`):
it is the answer — a headline total counted the way GitHub counts a PR, then a
breakdown of hand-written code only (source, tests and config apart) rolled up
by module so the branch names where its weight sits.

Hand it back as it stands. It is laid out on a column grid and its bars are a
share of their bucket; turning that into prose loses the comparison it exists to
make. Add a sentence only where the user asked something the numbers answer.

Run from another skill or a sub-agent, call the script the same way, from inside
the repo to measure: `bash ${CLAUDE_SKILL_DIR}/branchstat.sh [base]`.

`--md` renders it as a PR comment instead, footer included. The breakdown wants
`cloc` (`brew install cloc`); without it only the total prints, and it says so.

## Init mode (`/branchstat init`)

When the output above starts with `[branchstat init]`, do **not** hand the scan
back raw. Configure `branchstat.json` at the repo root for this repository:

1. Read the scan: existing `branchstat.json`, unmatched local globs, parent
   `branchstat.json` candidates, directories, extensions, rollup hint, current
   bucket counts, and suspect `source` files. Inspect specific files/dirs only
   if genuinely ambiguous.
2. Write or update `<repo-root>/branchstat.json` using **globs only** (`dir/`,
   `/root-dir/`, `*Test.kt`, `*.gradle`, `.claude/*.json`, `**/res/xml/*.xml`):
   - Supported keys: `extends` (file or directory path, string or array),
     `defaults` (boolean, default `true`), `rollup` (`"dot"` default, or `"dir"`
     for directory-structured repos), `exclude`, `tests`, `config`, `source`
     (explicit rescue back to `source`).
   - Prefer `"extends"` when a parent `branchstat.json` already covers this
     project's stack.
   - Emit only minimal globs matching files actually present in this repo —
     never boilerplate for absent languages. Drop stale rules listed under
     `Unmatched local globs` while preserving intentional project rules already
     in `branchstat.json`.
   - Built-in defaults are strictly universal (lockfiles, docs, generic build/
     asset/fixture dirs, `*.test.*`/`*.spec.*`/`tests/`/`__tests__/`/`e2e/`,
     YAML/TOML, dotfiles, `.github/`, `.husky/`, `.vscode/`, `.claude/*.json`,
     `branchstat.json`), so stack-specific files (`package.json`, `tsconfig*.json`,
     `*.config.*`, `*.stories.*`, `*Test.kt`, `*Tests.swift`, `*.gradle*`,
     `Info.plist`, `*.pbxproj`, etc.) go in `branchstat.json`.
3. Verify the config against the whole tracked tree:
   `git ls-files | bash ${CLAUDE_SKILL_DIR}/branchstat.sh --classify`
   Check bucket counts before vs after and sample reclassified files (including
   confirming no product source was accidentally moved into `excluded`, `tests`,
   or `config`). Refine `branchstat.json` once if anything looks off.
4. Report the resulting `branchstat.json`, before/after bucket counts, and key
   reclassified examples concisely.
