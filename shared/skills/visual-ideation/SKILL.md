---
name: visual-ideation
description: Run iterative visual and art-direction ideation in structured diverge-select-archive-converge (2+1) rounds rendered inside real-world target context. Use when exploring branding, social banners, visual identities, title cards, art directions, or conceptual layouts before locking a final asset.
---

# Visual Ideation

Explore visual directions and converge cleanly with the user through short, focused rounds: **diverge in real context -> multi-select + spatial pins -> archive previous round -> converge (2+1) -> lock & export**.

## 1. Ground in real references and real-world chrome

Before sketching anything, gather the actual context:

- **Brand & visual references**: read the project's existing brand primitives (tokens, verbatim SVGs, fonts, live site) so variants either honor them or intentionally push beyond them.
- **Real destination chrome**: never invent fake social headers, video frames, or app shells. Inspect or capture the real platform geometry, safe zones, avatar overlays, and aspect ratios (e.g. X `1500x500`, YouTube `2560x1440` TV/desktop/mobile safe bands, LinkedIn `2256x382`, video card safe areas) and mount each concept inside that real frame.
- **Right rendering medium**: choose the medium the concept calls for — pure HTML/CSS/SVG, procedural canvas, or headless Blender Cycles (`blender -b --python ...`, run in background for multi-frame renders) when real materials, penumbras, or lighting matter. Never fake physical lighting with crude CSS drop shadows when real rendering is available.

## 2. Workspace layout and per-round archiving

Keep the active canvas strictly focused on the current round:

- Put all active frames in one workspace `<workspace>/` as self-contained, numbered HTML artboards (`01-<slug>.html`, `02-<slug>.html`, ...) so they render side by side on the canvas and also work standalone in a browser.
- **Before generating round N+1**, move round N's HTML frames into a sibling archive workspace `<workspace>-archive/round-<N>/` (keeping shared assets intact or referenced cleanly) so rejected or superseded iterations never clutter the active view.
- Clear resolved canvas pins (`design clear_pins`) at the start of the next round after incorporating every pin note.

## 3. The diverge -> select -> converge (2+1) loop

1. **Diverge (Round 1, or after a conceptual reset)**: produce **3 to 6** genuinely distinct directions — differing in concept, composition, surface/material, and polarity, not cosmetic color tweaks of one layout.
2. **Self-QA before showing**: render a quick headless Chromium screenshot or contact sheet (`ffmpeg` tile) and inspect it yourself to catch clipping, broken assets, low contrast, or unintended artifacts before presenting the round.
3. **Present & ask**:
   - Open all current frames side by side in the Design canvas (`design open`), or write a lightweight `index.html` comparison sheet if no Design canvas is available.
   - List direct `file://` links to each frame with a short 3–6 word label in chat so the user can inspect any option full-screen.
   - Ask with `question` using **`multiSelect: true`** so the user can pick one or several directions to blend, while also accepting spatial canvas annotations (`[Design annotations]`).
4. **Converge (2+1 rule)**: once the user selects one or more directions, archive the previous round and produce **3 new variants**:
   - **2 variants** deepening, blending, or fixing specific pin notes on the chosen direction(s).
   - **1 orthogonal alternative** testing a different angle (polarity, material, framing, or compositional hypothesis) to avoid settling into a local optimum.
   - If the user rejects the entire conceptual register ("too busy", "not minimal enough"), switch back to a fresh 6-variant divergence round shaped by the new constraint rather than polishing the rejected track.
5. **Repeat** until the user explicitly locks a single winner.

## 4. Lock, produce, and capitalize

Once a direction is locked:

- Render the final native-resolution deliverables (e.g. high-sample Cycles or 2x/native raster exports) for every target surface and verify each output.
- If the locked result defines a reusable **art direction (DA)** rather than a one-off asset, distill its durable contract (tokens, CSS overrides, surface/lighting parameters, motion/transition defaults) into the project's brand or directions directory so downstream pipelines (social, web, video templates) can consume it directly.
