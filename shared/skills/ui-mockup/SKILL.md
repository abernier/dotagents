---
name: ui-mockup
description: Build hi-fidelity exploratory UI mockups of an existing app (Mobile and Desktop side by side) by rendering its real components and verifying the DOM before export. Use when designing, mocking up, or presenting a new UI feature, screen, or layout for an existing application.
---

# Hi-fidelity UI mockups

Exploratory mockups project a feature early and keep designs lean and mobile-first. Treat them as exploratory, never prescriptive: rationalize against the repo's design system (`DESIGN.md`, component conventions) during implementation.

## 1. Render the real app, never invent chrome

Never hand-code standalone HTML/CSS approximations of an existing app's sidebar, title bar, navigation, theme, or settings chrome.

- Mount a temporary entrypoint inside the repo's dev bundle (Vite/Next/Storybook) importing the real shell, navigation metadata, theme stylesheet, and components.
- Check Storybook stories, preview harnesses, and bridge stubs first so seeded state matches runtime shapes.
- **Reuse and disable rather than branching**: keep the real component with disabled controls for restricted modes instead of creating a bespoke stripped-down variant.
- **One place per job**: every status, setting, or action has one canonical home (never echoed across header, banner, and footer).
- Type-check the temporary entrypoint before capturing.

## 2. Capture live HTML+CSS with `xray-artboard snapshot` (primary workflow)

Capture the real running app into **one shared `theme.css`** and **thin editable HTML frames** (`mobile.html` `390×790` + `desktop.html` `1200×820`) compatible with Pine Design (live Tokens, Light/Dark modes, Style editing, `var(--token)` binding, DOM pins, and 2× PNG export):

```sh
# Single-screen shorthand
xray-artboard snapshot \
  --url http://127.0.0.1:4173/settings \
  --out-dir <design-workspace> \
  --label "Settings" \
  --wait-selector "[data-ready]"

# Multi-screen spec (supports xray selectors + extraThemes Light/Dark blocks)
xray-artboard snapshot --spec spec.json --out-dir <design-workspace>
```

| Output | Contents |
|---|---|
| `theme.css` | Deduplicated compiled CSS from `document.styleSheets`, hoisted root `--*` inline tokens, and optional `extraThemes` blocks (`.light`, `.dark`, `[data-theme="..."]`) |
| `mobile.html`, `desktop.html` | Editable frames (`<name>-mobile.html` / `<name>-desktop.html` when multi-screen) with `<meta name="pine-artboard">`, synced form values, and stripped runtime scripts/styles |
| `assets/<sha1-12>.<ext>` | Rewritten local/relative CSS `url(...)`, `<img src>`, and `<use href>` assets for 100% offline rendering (`data:` URIs preserved) |
| `xray.css` | Generated only when `xray` selector rules match; non-destructive overlay hidden when `html[data-xray-off]` is set |

- Bind the dev server to `127.0.0.1` (`--host 127.0.0.1`) so IPv6-only `localhost` bindings never fail with `ERR_CONNECTION_REFUSED`.
- Start the dev server and run `xray-artboard snapshot` in one shell command with `trap 'kill $VPID 2>/dev/null || true; rm -rf "$SCRATCH"' EXIT` — never leave dev servers running across turns.
- Match the user's preferred language unless asked otherwise.
- Unified flow: **capture live HTML+CSS (`ui-mockup`) → iterate and export 2× PNGs in Pine Design → attach to PR (`pr-evidence`)**.

## 3. Mandatory DOM verification gate

`xray-artboard snapshot` runs the DOM gate automatically on every `(screen, viewport)` and exits non-zero on failure (pass `--no-gate` only for diagnostics):

- `0` uncaught JS exceptions (`Runtime.exceptionThrown`) and `0` console/log errors.
- `scrollWidth <= innerWidth` (clamped to the target viewport width under mobile emulation).
- `0` visible, unclipped elements with `getBoundingClientRect().right > innerWidth + 2`.
- `0` stuck loading skeletons (`[aria-busy="true"]`, `[data-skeleton]`, `[data-slot="skeleton"]`, `.skeleton`) and non-empty rendered root text.

Fix any failure and recapture before showing mockups. For standalone JSON gate reports, run `xray-artboard check-gate gate.json`.

## 4. X-Ray diff overlay (New vs Modified; unframed = unchanged)

Real-app captures hide what is new vs reused. Use orthogonal X-Ray framing so reviewers distinguish changes in under a second:

- **New** (`#ff3b8d` magenta dashed outline + subtle tint): brand-new UI elements or components.
- **Modified** (`#818cf8` calm indigo dashed outline + subtle tint): existing components adapted in state, props, copy, or items.
- **Unframed = unchanged**: leave untouched chrome clean.
- **Live HTML mode (`xray-artboard snapshot`)**: add `xray: [{ selector, kind: "new" | "modified", note? }]` in `spec.json`. Matching elements get `data-xray` (+ optional short factual `data-xray-note`, e.g. `disabled`, `copy`) styled by `xray.css` and toggleable via `html[data-xray-off]`.
- **Static PNG artboard mode (`xray-artboard render`)**: when static screenshots are preferred, generate validated `1700×960` side-by-side PNG artboards with an interactive `X-Ray: ON/OFF` toggle via `xray-artboard render --spec spec.json --out-dir <dir>`.

For post-implementation PR visual evidence, see [`pr-evidence`](../pr-evidence/SKILL.md).

## 5. Completion criterion

Before reporting mockups as ready:

- Delete every temporary entrypoint, stub, or scratch script from the repo.
- Confirm `git status --short` has no leftover mockup files.
- Confirm no dev server or browser process remains running.
