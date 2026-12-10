---
name: perf-race
description: Run a benchmark-driven multi-candidate performance optimization race — baseline, isolated candidate worktrees (parallel or sequential), serialized A/B selection, one-by-one integration with gates, and cleanup. Invoke only when explicitly requested with /perf-race or $perf-race.
argument-hint: "[goal] [--swarm|--no-swarm] [--effort=low|medium|high] [--candidates=<n>] [--target=local|<host>|<device>] [--base=<ref>] [--bench=<cmd>] [--no-integrate]"
disable-model-invocation: true
codex-adapter: true
---

# Perf Race

A benchmark-driven multi-candidate optimization protocol: establish a clean
baseline, explore distinct hypotheses in isolated git worktrees, measure every
candidate honestly with A/B benchmarks, integrate winners **one by one** onto
the base branch with re-benchmarking and gates at every step, then clean up all
throwaway worktrees and artifacts.

This skill composes with the shared `bench` skill (`bench-lock`, `bench-remote`,
`bench-device`, `bench-ab`, `bench-compare`) for measurement discipline and the
shared `gates` skill (`lgtm` / `LGTM`) for validation and commit/push rules.
Follow both; never duplicate or weaken their checks.

## Arguments and defaults

Parse `$ARGUMENTS` for an optional goal statement and flags:

| Flag | Default | Meaning |
| --- | --- | --- |
| `--swarm` / `--no-swarm` | `--swarm` | Parallel sub-agents in isolated worktrees vs sequential execution in the current session |
| `--effort=low\|medium\|high` | `medium` | Exploration and refinement budget (see below) |
| `--candidates=N` | from `--effort` | Override the number of competing hypotheses |
| `--target=<host\|device>` | repo / bench default | Target host (`local`, remote quiet host via `bench-remote`, or phone via `bench-device`) |
| `--base=<ref>` | current `HEAD` | Control ref for all A/B comparisons and the starting point for integration |
| `--bench=<cmd>` | repo bench entry point | Explicit benchmark command or scenario flags |
| `--no-integrate` | off | Stop after the candidate leaderboard and recommendation without modifying the base branch |

If no goal or target metric can be inferred from `$ARGUMENTS` or the
conversation, ask in one line what metric/scenario to optimize before starting.

### Effort budget (`--effort`)

`--effort` is a portable workflow budget first:

- **`low`**: 2–3 candidates, quick hotspot read, at most one targeted fix pass
  on a promising defect, standard A/B verification.
- **`medium`** *(default)*: 3–5 candidates, targeted profiling and code-path
  analysis, fix pass on salvageable candidates with real wins, full A/B per
  candidate and per integration step.
- **`high`**: 5+ candidates, deeper profiling/instrumentation, root-cause debug
  and refinement loops on blocked or mixed candidates, full A/B plus extra
  device or stress leg when relevant.

If the active runtime exposes a per-sub-agent reasoning/thinking parameter, map
`--effort` to it on spawned workers. Otherwise never silently alter the user's
configured model or global settings — honor `--effort` through the budget above.

### Runtime portability

- **Sub-agents (`--swarm`)**: use the runtime's native parallel sub-agent
  mechanism (one worker per candidate, dispatched together). If delegation is
  unavailable in the active runtime, fall back to `--no-swarm` and state so
  explicitly; never claim to have spawned sub-agents.
- **Worktree isolation**: use native sub-agent worktree isolation when the
  runtime supports it; otherwise create throwaway worktrees explicitly with
  `git worktree add` from `--base` and clean them up at the end.

## Invariants

1. **Clean control base.** Verify `--base` has a clean working tree before
   branching or measuring. Never optimize on top of dirty, unmeasured edits
   unless the user explicitly scopes the race to uncommitted work.
2. **Parallel coding, serialized benchmarking.** Candidate exploration and
   implementation run concurrently across worktrees; **benchmarks on the same
   host or device always run strictly one at a time** under `bench-lock`. Never
   let two candidate workers benchmark on the same machine or device at once.
3. **Same control everywhere.** Every candidate and every integration step is
   measured A/B against the **same `--base` control ref**, with the same bench
   recipe and calm-machine checks (`bench` skill).
4. **No fake wins.** Inspect every winning diff for correctness, skipped work,
   memory/resource leaks, or broken invariants. A speedup that cheats the
   workload or leaks resources is a bug, not a win.
5. **Integrate one by one.** Never bulk-merge multiple candidates blind.
   Optimizations interact, conflict, or erode each other's gains; prove each
   step individually on top of the previous one.

## Phase 1 — Baseline and profiling

1. Inspect the repository's bench recipe, target scripts, and `package.json`
   gates. Resolve `--base`, `--target`, and `--bench`.
2. Verify `git status` is clean on `--base`.
3. Gather a baseline measurement on `--target` (or confirm an existing fresh
   baseline from the exact same `--base` and target) and profile/read the hot
   path to locate real bottlenecks (CPU, GPU, layout, IO, scheduling, memory,
   network concurrency, settle latency). Base every hypothesis on evidence from
   the code or profile, not guesswork.

## Phase 2 — Hypothesis portfolio

Design $N$ **genuinely distinct, orthogonal** candidate hypotheses targeting
different bottlenecks — avoid spending separate candidates on minor constant
tweaks of the same mechanism.

For each candidate (`cand-1-<slug>`, `cand-2-<slug>`, …), state briefly:

- The bottleneck targeted and mechanism of the change.
- Likely files touched.
- Expected win metric and specific regression/correctness risks to watch.

Keep each candidate tightly scoped to one mechanism so its diff stays auditable,
cherry-pickable, and easy to revert.

## Phase 3 — Isolated candidate implementation

Create one isolated git worktree per candidate branched from `--base`.

- **`--swarm` *(default)***: dispatch all candidates in parallel (one
  self-contained sub-agent per candidate). Give every worker:
  - Its worktree path and branch from `--base`.
  - Its exact hypothesis, scope boundaries, and what to leave untouched.
  - The repo's fast verification commands (typecheck + relevant unit tests).
  - Explicit rule: **do not run heavy benchmarks** inside the worker; code,
    verify correctness/tests locally, commit cleanly in the worktree (or leave
    an explicit diff), and return a distilled summary (files changed, mechanism,
    test results, risks).
- **`--no-swarm`**: implement each candidate sequentially in its own worktree
  from `--base`, running the same fast checks after each one.

## Phase 4 — Serialized A/B evaluation and triage

1. Before benchmarking each candidate, skim its diff for obvious correctness
   bugs, skipped work, or unbounded retention/leaks.
2. Benchmark viable candidates **sequentially**, one at a time, A/B against
   `--base` on `--target` following the `bench` skill (`bench-ab`,
   `bench-remote`, `bench-device`, `bench-compare`).
3. Triage every candidate honestly:
   - **Winner**: real statistically valid win on target metrics, zero guarded
     regressions, clean diff and sound semantics.
   - **Salvageable**: meaningful gain paired with a localized bug, regression,
     or leak — diagnose and fix it in that candidate's worktree (within the
     `--effort` budget) and re-run A/B to confirm.
   - **Drop**: noise-only, neutral, regresses guarded metrics, or complexity not
     justified by the effect.
4. Summarize the round in a concise leaderboard table (candidate, key deltas vs
   `--base`, resource/memory delta, verdict, reason).

If `--no-integrate` was passed, clean up throwaway worktrees (unless the user
asked to keep them for inspection) and stop here.

## Phase 5 — One-by-one integration and gates

Order the winning candidates from **lowest risk / foundational** to **most
invasive / highest-level**.

On the integration branch starting at `--base`, integrate **one winner at a
time**:

1. Apply the candidate cleanly onto the current tip (cherry-pick or port,
   resolving overlaps deliberately so invariants from earlier steps hold).
2. Run the repo's fast checks (typecheck + targeted tests) and fix any
   cross-candidate interaction.
3. Commit atomically with a focused commit message for that single optimization.
4. Run a serialized A/B benchmark of the new tip against the original `--base`.
   Check both **cumulative gain vs `--base`** and **marginal gain over the
   previous step**, plus zero regressions.
5. **Keep** the commit only if it improves (or preserves a needed invariant with
   measured payoff) with zero regressions. If it regresses or adds zero marginal
   value, fix the interaction and re-measure, or drop it (`git reset --hard` to
   the previous step).

After the last kept step, run the repo's full validation gate (`pnpm run lgtm`,
and `LGTM` when appropriate) following the `gates` skill — redirect output to a
log file and read the exit status and full output; never pipe a gate into
`tail`, `head`, or `grep`.

## Phase 6 — Cleanup and report

1. Remove every temporary candidate worktree (`git worktree remove` or the
   runtime's worktree cleanup tool) and delete throwaway `cand-*` branches, plus
   any temporary helper scripts or raw scratch logs created for the race.
2. Confirm `git status` is clean on the integration branch and `git log` shows
   only the kept atomic commits above `--base`.
3. Report concisely:
   - **Progression table**: `--base` → Step 1 → Step 2 → … → Final (cumulative
     deltas vs `--base` and marginal delta per step).
   - **Dropped candidates**: name and one-line reason.
   - **Validation gate**: exact command, exit code, and result.
   - **Kept commits**: hash and subject line. Do not push or open a PR unless
     the user explicitly asked for it (`gates` skill).
