---
name: shadcn-conventions
description: shadcn/ui house rules — stay as stock as possible, never hand-edit the CLI-managed ui directory, customize through theme tokens, className and wrappers, build from the official examples and blocks, apply a DESIGN.md without touching stock components. Use alongside the official shadcn skill whenever a project has a components.json, when adding, styling or composing shadcn/ui components, or when applying a DESIGN.md or brand spec.
disable-model-invocation: true
---

# shadcn conventions

These rules sit on top of the official `shadcn` skill, which owns the CLI, the
component APIs and the styling rules. Where the two disagree, these win.

## Stay stock

The goal is a project that looks like the shadcn docs: what a newcomer who
knows shadcn expects to find, and what the CLI can update tomorrow.

Before writing UI, look for the official answer, in this order:

1. A component the registry ships (`shadcn search`, `shadcn docs <component>`).
2. An official example of that component, or a block from
   [ui.shadcn.com/blocks](https://ui.shadcn.com/blocks), that already composes
   what you need: install or mirror it rather than inventing a new composition.
3. Only then, your own composition, built from stock components the way the
   official examples build theirs.

Prefer the stock variant, size and markup over a near-identical custom one.

## Reuse and disable rather than branching

When a mode or context restricts an existing surface (read-only view, offline
state, locked setting), keep the real component in place with its controls
disabled instead of branching into a bespoke stripped-down variant or ad-hoc
chrome.

## One place per job

Every status, setting or action has one canonical home in the app, never echoed
in two places at once (for instance, do not repeat connection state or
read-only cues across header, banner and footer).

## Never hand-edit the ui directory

The directory the CLI writes components to (`aliases.ui` in `components.json`,
typically `components/ui`) is vendored upstream code. Never edit it by hand,
not even to add a variant: the official skill's "edit the component source"
advice does not apply here. That keeps every component updatable with
`shadcn add <component> --overwrite`, with an empty `--diff`.

Customize from outside it instead, in this order:

1. **Theme tokens:** the CSS variables in the stylesheet `shadcn info` reports
   (`tailwindCssFile`), or a preset.
2. **`className` at the call site.**
3. **A wrapper or composed component** in the app's own feature code, never in
   the ui directory, that sets classes, defaults or composition around the
   stock primitive.

Blocks and examples the CLI installs outside the ui directory are app code:
edit them freely.

If a need truly cannot be met without changing a stock component, stop and ask
me rather than editing it.

## Applying a DESIGN.md

A `DESIGN.md` brand spec is welcome: keep it at the app root as the source of
truth for the look, and follow the official skill's design-system flow with
one change. Its foundations go where the flow puts them: the style or preset
for geometry, and theme tokens, radius, elevation, fonts and type scale in
`tailwindCssFile`. Its "map component recipes to variants" step, which edits
`cva` variants in the ui directory, does not apply. A recipe that tokens cannot
express becomes a wrapper or composed component outside the ui directory,
named after the recipe. List every recipe you could not reach that way when
you report back, instead of editing a stock component.
