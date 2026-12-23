---
name: test-conventions
description: Decide what to prove and what to commit — ephemeral end-to-end proofs in .scratch/ over unsolicited tests, behaviour over implementation, the cheapest level that proves it, data attributes over visible text, a failing check before a fix. Use when proving a PR, writing a test, starting a bugfix, or weighing an e2e or perf spec against a cheaper one.
disable-model-invocation: true
---

# Test conventions

## Repo policy comes first

If the repo defines its own test policy (in `AGENTS.md`, `CLAUDE.md`, or a repo test doc), follow it first — including over the bugfix reproduction step below.

## End-to-end proofs in `.scratch/` over unsolicited tests

Do not commit routine unit, functional, or UI tests by default. Committed tests carry permanent maintenance cost and often lock in implementation details before a shape settles.

Instead, **offer an ephemeral end-to-end proof in `.scratch/`** before declaring a behavioral change ready for review or merge (e.g. before `gh pr ready` — never before intermediate commits or draft PRs, and never unprompted behind the owner's back; use the harness's structured question tool such as `question` when available, else ask briefly in text):

1. **Drive the real artifact** — boot the actual app, daemon, CLI, or API (not mocks) and exercise the user flows changed by the branch, including edge and error paths.
2. **Record the proof** — summarize the verified scenarios and observed results under `## Evidence` in the PR body (or in the closing summary when not using PRs).
3. **Delete `.scratch/` before commit** — throwaway scripts never land in git.

Reserve permanent committed tests for:

- **Security and core invariants** (access boundaries, data integrity, crash or loss prevention).
- **Pure, subtle algorithms** (parsers, state machines, diff or math logic where edge cases regress silently).
- **Explicit owner requests** (or a repo policy that requires them).

When a permanent test is warranted, the rules below apply.

## Assert observable behaviour

Avoid tests that restate the implementation — a constant equal to itself, a template literal producing the expected string. Test **observable behaviour**: state transitions, edge cases, error paths, and the contract between a unit and its consumers.

Test at the cheapest level that exercises the real thing. For a pure module that is a plain Vitest unit test, colocated with the module as `Feature.test.ts`; that is the normal case, not a fallback. For a behaviour that needs real browser APIs — DOM, storage, URL — it is the cheapest level that provides them.

## Prefer the cheapest level that proves it

A plain Vitest run under node is the default: fast, colocated, no browser to boot. Reach higher only when the behaviour cannot be observed there.

When the project has Vitest browser mode, a hook or component that needs real browser APIs gets a browser-mode test rather than an e2e spec. When the project has Playwright, reserve e2e for what genuinely needs a full app boot, multi-tab coordination, or a real backend. A project with neither is not asked to add them for a test a unit can carry.

## Weigh an expensive test before writing it

Unit tests are cheap, and browser-mode tests nearly so. An e2e spec, or a perf-scenario step in a project that measures, is not: it runs on every future check, and it has to keep working as the UI changes. The ones that aim at a coordinate are the worst — the coordinate moves, the test fails, and the failure points at the wrong thing.

So it is a judgment call. Ask what the test catches that a cheaper one cannot, whether that regression is likely, and what a false failure will cost. Sometimes the answer is clearly yes: some behaviour only shows at that level. Often it is no.

If you skip it, say so where the feature's decisions live — its ADR when there is one — with what adding it later would need. An unrecorded gap gets argued about again.

A convention saying a change "ships with" a test says what a finished change includes. It does not say the test is free.

## No text-based assertions

Never assert on visible text to detect application state (`getByText("Synced")`) — translations change and text is ambiguous. Expose a `data-testid` or a semantic `data-*` attribute (`data-sync-state="synced"`) and assert on that.

## No wall-clock time or async races

Never rely on real time (`setTimeout`, `setInterval`, `Date.now`, `sleep`), polling loops, `fs.watch`, or concurrent promise ordering (`Promise.race`, interleaved async tasks) for synchronization. To test time-dependent logic (debounce, TTL, backoff, timeouts), inject a clock or extract a pure function `(state, now) => nextState`.

## Bugfix: reproduce first, then fix

Start every bug with a failing check, never a blind fix. `mattpocock-skills`' `tdd` and `diagnosing-bugs` (`mattpocock-skills:tdd`, `mattpocock-skills:diagnosing-bugs`) own the method; this is the bar it has to clear.

1. Reproduce — a focused check demonstrating the broken behaviour.
2. Fix minimally.
3. Run the full suite for regressions.

Colocate and commit the reproduction when it belongs in the repo's suite. If the repo restricts new tests or reproducing requires a heavy/async setup, run a throwaway scratch script (`.scratch/` or temp dir), verify red -> green, and delete it before committing.

## Keep the suite simple

One minimal end-to-end test file with pinned assertions beats a layered test architecture. No oracle machinery, no multi-layer suite, unless it was asked for. Don't constrain too early: too many tests, types or abstractions ossify a system before its shape is known.
