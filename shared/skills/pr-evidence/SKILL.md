---
name: pr-evidence
description: Capture X-Ray Mobile + Desktop visual evidence for every UI screen touched by a PR and attach the exported PNGs under ## Evidence in the PR body. Use before marking a UI-touching PR ready for review or when updating visual PR evidence.
---

# Visual PR Evidence (X-Ray)

Generate factual, real-app visual evidence for every UI surface changed in a pull request so reviewers can see what is new vs modified in seconds — without reading screenshots blindly or writing one-off HTML wrappers.

## 1. Detect UI impact from the PR diff

Inspect the branch diff against its base:

```sh
git diff --name-only <base>...HEAD
```

- List every screen, dialog, drawer, or state visually affected by the diff.
- If the diff touches UI source files (`*.tsx`, `*.jsx`, `*.vue`, `*.svelte`, `*.css`) **only** for non-visual logic (validation, telemetry, types), record `no-visual-change` in `## Evidence` with a one-line reason and stop.
- Never invent screenshots for untouched screens or hand-code fake chrome.

## 2. Capture the real app (Mobile + Desktop)

Follow [`ui-mockup`](../ui-mockup/SKILL.md) sections 1–4 — and any repo-specific adapter (such as `pine-mockup`) when present:

- Render the real app shell, theme, and components at **Mobile (`390×790` @ 2×)** and **Desktop (`1200×820` @ 2×)** in one self-contained `127.0.0.1` command with an `EXIT` cleanup `trap`.
- Record live DOM `getBoundingClientRect()` coordinates for every `new` and `modified` zone on both viewports.
- Run the mandatory DOM verification gate and validate its JSON report with:

```sh
xray-artboard check-gate gate-report.json
```

Do not proceed until every `(view, viewport)` passes (`0` page errors, `scrollWidth <= innerWidth`, `0` unclipped right-edge overflow, `0` stuck skeletons, non-empty root).

## 3. Assemble deterministic X-Ray artboards and export PNGs

Write a JSON spec listing each impacted screen (`file`, `label`, `title`, `subtitle`, `badge`, `mobile`, `desktop` with `zones`) and generate the `1700×960` HTML artboards (`<meta name="pine-artboard" content="1700x960">`, `New` magenta `#ff3b8d`, `Modified` indigo `#818cf8`, `Unframed = unchanged`, interactive `X-Ray: ON/OFF` toggle):

```sh
xray-artboard render --spec spec.json --out-dir <artboard-dir>
```

`xray-artboard` rejects canvas clipping and out-of-bounds zones before writing. Preview the HTML artboards in Pine's Design pane (when available) and export 2× PNGs (or screenshot the rendered `1700×960` artboards at 2× via headless Chrome).

## 4. Attach to the PR body and clean up

- Host the exported PNGs using the repo's or owner's asset upload mechanism (never commit temporary captures or entrypoints to the PR branch) and verify HTTP `200` on every image URL.
- Add a `### Visual evidence (X-Ray diff — Mobile 390×790 + Desktop 1200×820)` subsection inside `## Evidence` in the PR description (`gh pr edit`).
- Delete all temporary harness files and scratch scripts, confirm `git status --short` is clean, and confirm no dev server or browser process remains running.
