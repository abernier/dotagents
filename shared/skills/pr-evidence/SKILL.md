---
name: pr-evidence
description: Capture X-Ray Mobile + Desktop visual evidence for every UI screen touched by a PR and attach the exported PNGs under ## Evidence in the PR body. Use before marking a UI-touching PR ready for review or when updating visual PR evidence.
---

# Visual PR Evidence (X-Ray)

Generate factual, real-app visual evidence for every UI surface changed in a pull request so reviewers see what is new vs modified in seconds — reusing the same live HTML+CSS pipeline as [`ui-mockup`](../ui-mockup/SKILL.md).

## 1. Detect UI impact from the PR diff

Inspect the branch diff against its base:

```sh
git diff --name-only <base>...HEAD
```

- List every screen, dialog, drawer, or state visually affected by the diff.
- If UI source files (`*.tsx`, `*.jsx`, `*.vue`, `*.svelte`, `*.css`) changed **only** for non-visual logic (validation, telemetry, types), record `no-visual-change` in `## Evidence` with a one-line reason and stop.
- Never invent screenshots for untouched screens or hand-code fake chrome.

## 2. Capture live HTML+CSS (primary) or static PNG artboards

Follow [`ui-mockup`](../ui-mockup/SKILL.md) (and any repo adapter such as `pine-mockup`) inside one self-contained `127.0.0.1` command with an `EXIT` cleanup `trap`.

### Primary: live HTML+CSS snapshot → Design 2× PNG export

1. Write a `spec.json` listing each impacted screen (`url`, `name`, `label`, optional `waitSelector`, `extraThemes`, and `xray` selector rules for `new` / `modified` elements).
2. Capture into a Design workspace (runs the mandatory DOM gate automatically on Mobile `390×790` + Desktop `1200×820`):

```sh
xray-artboard snapshot --spec spec.json --out-dir <design-workspace>
```

3. Open `<design-workspace>` in Pine Design to inspect frames (live Tokens, Light/Dark modes, non-destructive `xray.css` overlay) and export **2× PNGs** directly from Design.

### Fallback: static PNG X-Ray artboards

When you already have static Mobile (`390×790` @ 2×) and Desktop (`1200×820` @ 2×) PNG screenshots with `getBoundingClientRect()` zones:

```sh
xray-artboard check-gate gate-report.json
xray-artboard render --spec spec.json --out-dir <artboard-dir>
```

`xray-artboard render` rejects canvas clipping, out-of-bounds zones, and empty `zones` arrays (pass `--allow-empty-zones` only for intentional unchanged baselines) before writing `1700×960` HTML artboards for 2× PNG export.

### X-Ray zone accuracy rules

- **Scope every selector to the feature container** (e.g. `[data-slot="code-panel"] [role="tablist"]`, never bare `[role="tablist"]` or `button` that match outer app chrome).
- **Measure strictly after settle, immediately before capture**: finish all layout/image/transition waits first, then read `getBoundingClientRect()` / `boundingBox()`, then call `screenshot({ animations: "disabled" })` with zero wait in between.
- **Never eyeball coordinates or silently drop missing zones**: throw if any target selector is missing or zero-sized so stale selectors get fixed against the real DOM.
- **Verify every exported artboard (100% of screens, Mobile + Desktop)** before uploading: confirm each box tightly frames its labeled control with zero clipped or overlapping `.xr-note` pills.

## 3. Attach to the PR body and clean up

- Host the exported 2× PNGs via the repo's or owner's asset upload mechanism (never commit temporary captures or entrypoints to the PR branch) and verify HTTP `200` on every image URL.
- Add a `### Visual evidence (X-Ray diff — Mobile 390×790 + Desktop 1200×820)` subsection inside `## Evidence` in the PR description (`gh pr edit`).
- Delete all temporary harness files and scratch scripts, confirm `git status --short` is clean, and confirm no dev server or browser process remains running.
