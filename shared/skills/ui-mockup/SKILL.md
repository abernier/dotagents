---
name: ui-mockup
description: Build hi-fidelity exploratory UI mockups of an existing app (Mobile and Desktop side by side) by rendering its real components and verifying the DOM before export. Use when designing, mocking up, or presenting a new UI feature, screen, or layout for an existing application.
---

# Hi-fidelity UI mockups

Exploratory mockups exist to help project a feature early and keep designs simple and mobile-first. Treat them as exploratory, never prescriptive: always rationalize against the repo's design system (`DESIGN.md`, component conventions) during implementation.

## 1. Render the real app, never invent chrome

Never hand-code standalone HTML/CSS approximations of an existing app's sidebar, title bar, navigation, theme, or chat/settings chrome.

- Mount a temporary entrypoint inside the repo's own dev bundle (Vite/Next/Storybook) that imports the real shell, navigation metadata, theme stylesheet, and feature components.
- Check existing Storybook stories, preview harnesses, and bridge stubs first so store seeding and platform globals match real runtime shapes (no ad-hoc guessing).
- **Reuse and disable rather than branching**: when a mode or context restricts an existing surface (read-only view, offline state, locked setting), keep the real component in place with its controls disabled instead of branching into a bespoke stripped-down variant or ad-hoc chrome.
- **One place per job**: every status, setting, or action has one canonical home in the app, never echoed in two places at once (for instance, do not repeat connection state or read-only cues across header, banner, and footer).
- Type-check the temporary entrypoint before capturing.

## 2. Mobile + Desktop side by side

- Render Mobile (e.g. `390×790` at 2×) and Desktop (e.g. `1200×820` at 2×) side by side for every screen so mobile constraints keep the design lean.
- Match the user's preferred language unless asked otherwise; export final artboards at 2×.

## 3. Capture cleanly in one self-contained command

- Bind the dev server explicitly to `127.0.0.1` (`--host 127.0.0.1`) so IPv6-only `localhost` bindings do not cause `ERR_CONNECTION_REFUSED`.
- Start the dev server and headless Chrome for Testing in one shell command with `trap 'kill $CPID $VPID 2>/dev/null || true; rm -rf "$SCRATCH"' EXIT` — never leave background dev servers running across turns.
- Set viewports via Playwright (`viewport` + `deviceScaleFactor: 2`) or CDP `Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 2, mobile })`. Never use macOS Chrome CLI `--window-size` below 500 px with `--screenshot` (it clamps width and crops the right edge).
- Match the capture aspect ratio to the artboard frame so `object-fit` does not clip UI edges.

## 4. Mandatory DOM verification gate

Never trust exit code 0 or PNG file size alone (especially when image inspection is unavailable). Before exporting or showing any mockup, verify every `(view, viewport)` capture in the live DOM:

- `0` uncaught JS exceptions (`Runtime.exceptionThrown` / `pageerror`).
- `document.documentElement.scrollWidth <= window.innerWidth`.
- `0` visible, unclipped elements with `getBoundingClientRect().right > window.innerWidth + 2`.
- `0` stuck loading skeletons and non-empty rendered root text/slots matching the real shell and target view.

If any assertion fails, fix the cause and recapture before showing the user.

## 5. X-Ray diff overlay (New vs Modified; unframed = unchanged)

Full-screen real-app captures hide what is new vs reused from the existing app. Add an X-Ray diff overlay on the **HTML artboard wrapper** (never injected into the app DOM) so reviewers can separate new UI from adapted or untouched chrome in under a second:

- **Orthogonal visual language**: never reuse the target app's theme colors, border radii, or UI fonts for the overlay, so annotations can never be mistaken for app chrome. Draw sharp `0px` L-shaped **corner brackets** connected by a light `1px dashed` perimeter, positioned from live DOM `getBoundingClientRect()` measurements.
- **Two attention levels + silence**:
  - **New** (high-contrast magenta, e.g. `#ff3b8d`, with subtle tint): brand-new UI elements or components — draws the eye immediately.
  - **Modified** (calm, low-contrast slate/indigo, e.g. `#818cf8` corners at ~70% and dashed border at ~28%): existing components adapted in state, props, copy, or menu items — stays quiet.
  - **Unframed = unchanged**: leave untouched existing chrome unframed so 90% of the screen stays clean.
- **Let the legend speak**: put a compact monospace legend (`New`, `Modified`, `Unframed = unchanged`) and an interactive `X-Ray: ON/OFF` toggle button in the artboard header. Never repeat status words (`New`, `Existing`, `Unchanged`) on individual zones — only attach a tiny factual monospace note when helpful (e.g. `disabled`, `copy`, `Mode: Read-only`).
- **Use `xray-artboard` instead of hand-writing wrappers**: generate validated `1700×960` HTML artboards (`<meta name="pine-artboard">`) via `xray-artboard render --spec spec.json --out-dir <dir>` and verify DOM gate JSON reports via `xray-artboard check-gate gate.json`. For post-implementation PR visual evidence, see [`pr-evidence`](../pr-evidence/SKILL.md).

## 6. Completion criterion

Before reporting the mockups as ready:

- Delete every temporary entrypoint, stub, or scratch script from the repo.
- Confirm `git status --short` has no leftover mockup files.
- Confirm no dev server or browser process remains running.
