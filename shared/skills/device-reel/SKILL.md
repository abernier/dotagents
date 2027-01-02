---
name: device-reel
description: Make a film of an app running on 3D device models (phone, laptop, tablet) rendered in Blender, from a brief to a delivered file. Use when the user wants a product film, launch video or device mockup of their app; or when correcting, re-cutting or re-rendering one already under way.
argument-hint: "[--fps <60|30>]"
---

# Device reel

A device reel is a film of an app at work on the screens of 3D device models,
rendered in Blender. Three sources decide it, each with one home:

| Source    | Lives in               | Decides                                    |
| --------- | ---------------------- | ------------------------------------------ |
| Mechanics | this file              | the steps and their checks, for every film |
| Brief     | `<film>/brief.json`    | this film: devices, story, engines, delivery |
| Look      | a look source          | taste: studio, light, lens, motion, cuts   |

Every number of taste comes from the brief's look. A film is one directory,
and the user's approval is a reply in the conversation, asked for with the
evidence in front of them.

How to launch the app hidden, its stand-ins, its simulator and its demo data
are that project's knowledge: read the app-launch recipe from the project's
own skill or docs, and write there what this film teaches about it.

## Commands

| Command              | Does                                                           |
| -------------------- | -------------------------------------------------------------- |
| `reel-doctor`        | says what this machine still lacks to make a film              |
| `reel-config`        | shows and changes the settings every film shares               |
| `reel-looks`         | lists the looks available, fetches one from a web address      |
| `reel-brief-check`   | prints what the brief still lacks                              |
| `reel-storyboard`    | validates `storyboard.json` and renders a drawn 3-value shooting board (HTML + optional PNG) |
| `reel-contact-sheet` | tiles the film, a row per shot: first, middle and last frame   |
| `reel-render-shot`   | renders one shot (or `--start`/`--end` frame slice) until it holds exactly its frames, or fails |
| `reel-bundle`        | packs a shot into a portable archive, renders a frame slice on any worker, and merges verified chunks |
| `reel-assemble`      | builds the film from the graded shots, or 2D edit footage (`--stage edit`), in the cut list's order |

They live in `bin/`, beside this file, and need Node 22.18 or later and
nothing else. Where `reel-doctor` is on PATH, call them by name; elsewhere
call each by its path, `<this skill's folder>/bin/reel-<name>`. Each one's
options are in its `--help`, its output and exit codes in the header of its
`reel.<name>.mts`.

## Looks

A **look** is one file, `<name>.md`, prose for you to read, and a **look
source** is a folder of them. The brief names a look; it is taken from the
first source that has it:

1. the film's own `looks/`;
2. the private folder, `~/.agents/looks/`: its own files, then each of its
   subfolders in name order;
3. the folders the settings list (`reel-config add looks <folder>`), in order;
4. the looks fetched from a web address (`reel-looks add <url>`);
5. this skill's `looks/`, which ships `TEMPLATE.md` and the looks free to
   publish.

`reel-looks list` shows every look with its source and file.

A shared, access-controlled online folder (a synced cloud drive, a private
repository checked out) becomes a source by linking it under the private
folder or adding it to the settings; whoever is invited to it shares its
looks.

A look at a web address is fetched once and read from its copy; the brief may
name it by its name or by its address. When `reel-looks add` exits 3 the
address is protected: read the document with a connector or authenticated
tool of this session and store it as that message says. With no access to
it, say so plainly and let the user choose another look.

To write a look, copy `looks/TEMPLATE.md` to `<name>.md` in the source it
belongs to and give every field a value. A recipe that is someone else's
goes in a private source, with its origin in one line.

## Camera profiles (optional)

`cameras.json` beside this file ships 4 opt-in macro/product cinema profiles
(plus `none` for raw/disabled). A camera profile **only** configures physical
optics (sensor width, focal length, DoF aperture/blades, linear GPU compositor
Fog Glow & optional Lens Dispersion) and ffmpeg film finish (vignette, grain,
BT.709 tags) — it **never** alters camera placement, framing, or motion.

| Slug | Camera + lens | Optics | Character |
| --- | --- | --- | --- |
| `alexa35-master-macro` | ARRI Alexa 35 · Zeiss Master Macro 100mm | 27.99 mm, 100 mm, f/5.6, 9 blades | Clinical flat-field S35, zero CA, subtle luma grain |
| `hasselblad-xcd-120-macro` | Hasselblad X2D · XCD 120mm f/3.5 Macro | 43.8 mm, 120 mm, f/4.5, 9 blades | Medium-format separation, zero CA, ultra-fine grain |
| `leica-apo-75` | Leica SL · APO-Summicron-SL 75mm | 36.0 mm, 75 mm, f/4.0, 11 blades | Editorial contrast, creamy 11-blade bokeh, mild vignette |
| `cooke-s4-vision3` | ARRI Alexa LF · Cooke S4/i 75mm + Vision3 250D | 36.7 mm, 75 mm, f/3.5, 8 blades | Warm cinema halation, 35mm clumped grain |

- **Brief**: set optional `"camera": "<slug>"` (or `"none"`) in `brief.json`;
  `reel-brief-check` validates it against `cameras.json`.
- **Blender (step 6)**: load `reel.camera.py` beside this file via
  `importlib.util.spec_from_file_location` and call
  `apply_camera_profile(scene, cam_obj, "<slug>", focus_obj=screen_obj)`
  (works on Blender 5.x `compositing_node_group` and 4.x `node_tree`).
- **Assemble (step 9)**: `reel-assemble --out <output>.mp4 --camera <slug>`
  (or omit `--camera` to inherit `brief.camera`; pass `--camera none` to skip
  post finish). Encodes `10-bit HEVC` (`libx265 -tag:v hvc1 -preset slow -tune
  grain -crf 8`, `yuv420p10le`, explicit full-range RGB -> BT.709 `tv` matrix;
  pass `--codec h264` only when an 8-bit `yuv420p` upload copy is required).
  Applies vignette in full-range `rgb24` before BT.709 conversion so 10-bit
  gradients never band, followed by 10-bit luma/clumped grain.

## Lighting profiles (optional)

`lighting.json` beside this file ships 5 opt-in brand-agnostic Cycles
screen-on studio lighting profiles (plus `none` for raw/custom rigs). Each
profile protects screen UI contrast via object-level Light Linking, Family of
Angles negative fill, and an AR-coated display shader (`Coat IOR 1.35`,
`Coat Roughness 0.012`) whose camera emission auto-compensates by
`2 ** (-exposure)` while dosing physical screen spill onto the surrounding set.

| Slug | Polarity | Reference | Signature |
| --- | --- | --- | --- |
| `layered-gradient-scrim` | `any` | Apple / Peter Belanger | Overhead gradient scrim, opposing side strips, frontal negative fill, screen-only diagonal glass sweep |
| `darkfield-rim-hero` | `dark` | Apple Pro / Karl Taylor | Near-black void, +/-120 deg 6200K/5000K tight rim strips, zenithal rear blade, grounding screen spill |
| `swiss-industrial-tabletop` | `light` | Braun / Dieter Rams / TE | Giant high-key overhead softbox (Light Linking excluded on screen), white reflectors, close bright-field black cards |
| `architectural-chiaroscuro` | `any` | Deakins / Leica / B&O | Warm 4050K physical gobo sun slit across wall & plinth, cool 6000K top scrim in shadow pocket, opposite negative fill |
| `north-window-editorial` | `any` | Kinfolk / Cereal | Large soft -95 deg 5800K north window with progressive falloff, gentle warm 4350K room bounce, camera negative fill |

- **Brief**: set optional `"lighting": "<slug>"` (or `"none"`) or an object
  `{"profile": "<slug>", "side": "left" | "right", "exposure_bias": 0.0, "rim": true}`
  in `brief.json`; `reel-brief-check` validates it against `lighting.json`.
- **Blender (step 6)**: load `reel.lighting.py` beside this file via
  `importlib.util.spec_from_file_location`, call
  `rig = apply_lighting_profile(scene, "<slug>", anchor=..., device_scale=..., camera=cam_obj, screen_objects=[screen_obj], set_objects=[slab_obj, back_wall_obj], polarity="dark")`
  (optional `backdrop_y` overrides close-wall detection from `set_objects` so
  backdrop lights never clip behind a near wall), then
  `configure_screen_material(screen_obj, rig)` (works on Blender 4.x and 5.x).

## Three-axis pipeline separation

A product film pipeline separates three orthogonal axes, each with one owner:

| Axis | Owner | Decides |
| --- | --- | --- |
| **Art Direction / Production Design / Lookdev** | Brand / look source (`<look>.md`, set builders) | Sets, plinths, materials, palettes, typography, and profile compatibility allowlists |
| **Lighting / Gaffer** | `device-reel` (`lighting.json`, `reel.lighting.py`) | Reusable screen-on lighting primitives: gradient scrims, Light Linking, Family of Angles flags, AgX-compensated AR screen shader |
| **Camera / Optics** | `device-reel` (`cameras.json`, `reel.camera.py`, `reel-assemble`) | Physical sensor, lens, DoF, GPU linear compositor glare/dispersion, and film finish |

Brands keep visual identity strictly in sets, materials, palettes, and
allowlists without duplicating light rigs or camera math; `device-reel` owns
reusable lighting and optical primitives; the consuming workflow orchestrates
variety and rotation across releases.

- **Call order (`reel.camera` <-> `reel.lighting`)**: safe in either order.
  `apply_lighting_profile` writes `scene["device_reel_screen_cam_emission"]`
  and raises any existing `CompositorNodeGlare` threshold to at least
  `1.15 * cam_emission` (or the lighting profile's higher multiplier).
  `apply_camera_profile` reads `scene.get("device_reel_screen_cam_emission")`
  when creating `CompositorNodeGlare` and sets
  `threshold = max(profile_threshold, 1.15 * cam_emission)`, preventing bloom
  on UI text regardless of which helper runs first.

Canonical references grounding this split:

- *Light: Science and Magic* (Fil Hunter, Steven Biver, Paul Fuqua) — *family
  of angles*, *dark-field*, and *bright-field* as universal optical primitives.
- Peter Belanger on Apple product photography ([*The Verge*, 2013](https://theverge.com/2013/5/8/4311868/the-illusion-of-simplicity-photographer-peter-belanger-on-shooting))
  — layered, material-driven lighting decoupled from industrial design and
  camera body.
- Live-action film department split (Production Design vs Gaffer/Grip vs
  Camera Dept), e.g. [*American Cinematographer* on *Once Upon a Time in Hollywood*](https://theasc.com/article/back-in-time-making-once-upon-a-time-in-hollywood).
- Pixar CGI pipeline separation (Production Design / Color Script vs
  Layout/Camera vs reusable Lighting Kits): [*Post Magazine* on *Lightyear*](https://postmagazine.com/publications/2022/july-august-2022/disney-pixars-lightyear)
  and [Production Designers Collective](https://productiondesignerscollective.org/how-do-you-define-production-design-for-animation).

## Drawn storyboard (pre-capture shooting board)

Before capturing screen footage or building 3D scenes, `reel-storyboard`
produces a drawn **pre-production shooting board** (`storyboard.json` ->
`storyboard.html` / optional `storyboard.png`) so the user can review and
adjust framing, beats, camera motion, pacing, and audio cheaply before render.
Brand repositories may supply a visual skin via `--theme-css` and `--brand-mark`,
while `device-reel` owns the canonical film grammar and generator:

- **Beat-to-Continuity 3-value clarity** (Pixar / Disney Animation — *The Illusion
  of Life*, Story -> Layout pipeline): panels use 3 tonal values (studio
  background, neutral hardware bezel, active UI wireframe) plus 1 focal accent.
- **Two-system arrow grammar** (Mark Simon — *Storyboards: Motion in Art*):
  solid filled accent arrows for UI/subject interactions (`tap`, `move`,
  `swipe`, `scroll`, `drag`), distinct from hollow outlined arrows and dashed
  inner target boxes for camera movement (`dolly-in`, `dolly-out`, `pan`,
  `tilt`, `arc`, `rack-focus`).
- **Overhead blocking inset** (Steven D. Katz — *Film Directing Shot by Shot*):
  compact top-down floor plan on 3D panels showing backdrop, device angle,
  camera `A -> B` path, and key-light side before Blender opens.
- **6-field commercial shooting board metadata** (AICP / agency production):
  stable panel IDs (`P01`, `P02`...) aligned with `cuts.json`, shot size/optics
  (`ECU`/`CU`/`MCU`/`MS`/`WS`/`2D`), camera move, running timecode + frame
  count at `fps`, UI action beat, and audio/SFX + out transition.

Bootstrap from an existing brief with `reel-storyboard storyboard.json --init-from brief.json`,
refine panels (see `storyboard.example.json`), then render with
`reel-storyboard storyboard.json --out storyboard.html [--png storyboard.png] [--panels-dir panels/] [--theme-css <brand.css>]`.
`reel-storyboard` emits `<meta name="pine-artboard" content="WxH">` sized for the full sheet (and with `--png`, measures the exact rendered scroll height in headless Chrome via CDP so neither the PNG nor HTML canvas viewers clip bottom rows). Pass `--panels-dir <dir>` to also emit one uniformly sized HTML artboard per panel (`P01.html`, `P02.html`, ...) for side-by-side multi-artboard review without single-frame height limits.

## The film on disk

```
<film>/brief.json                the brief
<film>/storyboard.json           pre-capture drawn shooting board specification
<film>/storyboard.html           drawn 3-value shooting board (plus optional storyboard.png)
<film>/cuts.json                 the cut list: {"fps": 60, "shots": [{"name": "wide", "frames": 210}]}
<film>/shots/<name>/edit/        the screen footage of the shot (edit/<device>/ when it shows several screens)
<film>/shots/<name>/shot.blend   the saved scene of the shot, running from frame 1
<film>/shots/<name>/raw/         its ungraded frames, when a grade script is used
<film>/shots/<name>/graded/      its finished frames, 0001.png onwards
<film>/<output>.mp4              the film
```

The **shot** is the unit of work, and the **cut list** is the single source
of the film's order and of each shot's length. A change to one shot rebuilds
that shot's folder and nothing else; a change of order or length is an edit
of `cuts.json`. Run the commands from the film's directory.

## Steps

### 0. Setup

On the first film on a machine, run `reel-doctor`. Each `missing` line names
an item and what it needs: fix it yourself where you can, otherwise tell the
user exactly what to install. An `absent` line is an option left unused.

When the missing item is `look`, offer the user, in this order:

1. an address or a file of a look they have: `reel-looks add <url>`, or copy
   the file into the private folder;
2. a shared folder of looks already on this disk:
   `reel-config add looks <folder>`;
3. writing one with them from `looks/TEMPLATE.md`.

Done when `reel-doctor` exits 0.

### 1. Brief

Copy `brief.example.json` (beside this file) to `<film>/brief.json` and fill
every field from the request. Ask the user for each field the request leaves
open, in one message.

- `story` lists the beats in order, each one a real action of a real user.
- `fidelity.real` names what must be a real capture, `fidelity.reproduced`
  what may be rebuilt to look real, `fidelity.elide` the steps of the real
  flow the film may skip.
- `privacy` lists everything of the user's that a screen will show: e-mail
  addresses, avatars, browser extensions, device names on the local network.
  Each item is `approved` by the user or `neutralised` in the capture.
- `look` names a look of one of the look sources, or its web address. When
  the user names none, show them `reel-looks list` and let them pick.
- `camera` (optional) names a profile from `cameras.json` (or `none` to keep
  raw optics/encode); `reel-brief-check` validates it when present.
- `lighting` (optional) names a profile from `lighting.json` (or `none`), or
  an object `{ profile, side?, exposure_bias?, rim? }`; `reel-brief-check`
  validates it when present.
- `delivery.fps` (overrideable via `--fps <n>`) defaults to **`60`** so short
  UI transitions, spring curves, and scroll morphs (150–400 ms) render
  smoothly across capture, Blender (`scene.render.fps`), and `cuts.json`. Lower
  rates (e.g. `30`) remain supported when explicitly requested.
- When producing a series of films for one release of a multi-platform app,
  balance device classes across **mobile**, **tablet**, and **desktop**, and
  **start on mobile** whenever the first feature runs on mobile/responsive UI
  (open on desktop only if the feature is strictly desktop-only, then take
  mobile on the next compatible film, followed by tablet and desktop).

Read the look's file; `reel-brief-check` reports a look that is missing,
shadowed or behind an unreadable source. Where the brief and the look disagree (a duration outside the
look's range, sound where the look has none), name the conflict and let the
user choose.

Done when `reel-brief-check` exits 0 and the user has
approved the brief as shown to them.

### 2. Storyboard (pre-capture drawn shooting board)

Walk the real flow in the real app, from a clean install, and write down
every action the user performs: installing, signing in through the system
browser, granting a permission, scanning a code with the phone's camera,
waiting. Each action becomes a beat of `story`, or an entry of
`fidelity.elide` the user has approved.

Author `storyboard.json` (or bootstrap it with
`reel-storyboard storyboard.json --init-from brief.json`) mapping each beat to
a numbered panel (`P01`, `P02`...) with shot size, framing anchor, schematic UI
elements, Mark Simon UI/camera arrows, Katz overhead blocking (for 3D shots),
duration, audio cues, and transitions. Render `storyboard.html` (and
`storyboard.png` when sharing inline) with `reel-storyboard`.

Share the drawn shooting board as a working document before capture/render
(non-blocking in autonomous pipelines; conversational working check when
interactive) so the user can reference panel IDs (`P01`, `P02`...) to tighten
framing, beats, or camera motion before spending capture or Blender time.

Done when every action of the walk-through maps to a beat or to an approved
elision, `reel-brief-check` exits 0, and `reel-storyboard --check` exits 0.

### 3. Capture

Capture the screen footage of every beat, following the project's app-launch
recipe, with the manners of a guest on the user's machine:

- Run headless or hidden; the user's focus and frontmost app stay theirs.
- Give every app a throwaway profile, home and data directory made for this
  film; the user's own profiles and app data stay as they are.
- Capture each `fidelity.real` item from the running app; build each
  `fidelity.reproduced` item from measurements of the real thing.
- Keep the whole visible interface close to real-world use — including any open
  sidebar, navigation, lists, conversation history and replies. Seed realistic
  data and responses; never leave stub/echo outputs (`Echo: ...`), bare empty
  shells, or placeholder text on screen.
- **Match logical display resolution to the physical device** rather than
  stretching a tiny viewport across a large monitor (typical logical desktops:
  `3440×1440` or `2560×1080` @2x on 34–40" 21:9 ultrawides, `5120×1440` on 49"
  32:9, `3008×1692` @2x on 32" 6K, `2560×1440` @2x on 27" 5K, `1728×1117` @2x
  on 16" laptops, `1440–1536×900–960` @2x on 13–14" laptops, `1376×1032` or
  `1480×924` @2x on tablets). Rely on closer camera framing for detail
  legibility rather than inflating UI scale artificially.
- **Deterministic frame-rate & animation capture (default `60 fps`):** capture
  and export screen footage at `delivery.fps` (default `60`, overrideable via
  `--fps <n>`). Never record short UI transitions (150–400 ms CSS transitions,
  spring panels, scroll morphs) with a wall-clock `Page.captureScreenshot`
  loop: a single high-DPI PNG screenshot can take ~150–250 ms wall-clock,
  causing the entire transition to finish between two frames. Either record
  natively at target FPS (e.g. CDP `Page.startScreencast` or native simulator /
  emulator recording normalized via `ffmpeg -vf fps=<fps>`) OR freeze the
  browser animation clock via CDP `Animation.enable` +
  `Animation.setPlaybackRate({ playbackRate: 0 })` and advance every running or
  pending time-based animation in `document.getAnimations({ subtree: true })`
  (strictly filtering `a.timeline === document.timeline` so progress-based
  `ScrollTimeline`/`ViewTimeline` animations do not throw `TypeError`) by
  `1000 / fps` ms per frame (calling `a.finish()` when reaching `endTime`),
  awaiting one `requestAnimationFrame` before each screenshot. Verify
  intermediate motion numerically on the captured frames rather than assuming a
  transition was caught.
- **Lived-in windowed desktop & authentic OS chrome (never hand-drawn or invented):**
  prefer framing the target app in a naturally proportioned OS window (matched
  to the device's OS chrome over an authentic wallpaper) instead of stretching
  it edge-to-edge across empty voids or dropping OS chrome to hide it.
  - **On the host OS** (e.g. macOS when capturing on a Mac): NEVER hand-draw or
    invent Docks, menu bars, app icons, OS widgets, or fake desktop apps in
    HTML/CSS/SVG. Capture real OS chrome, extract real app icons directly from
    installed system/app bundles (e.g. `sips -s format png -z 256 256 *.icns`
    on macOS) and real wallpapers from system desktop pictures, and capture
    real background apps or isolated public browser windows (dismissing any
    consent or watch-history interstitials before snapshotting).
  - **On mobile & tablet simulators and emulators (iOS/iPadOS via `xcrun simctl` on macOS, Android phones/tablets via headless `emulator` + `adb`)**: prefer headless simulators/emulators over physical devices, and always verify and target the **latest available stable OS runtime / Android system image** (check `xcrun simctl list runtimes` / `sdkmanager --list` and install the newest stable runtime or phone/tablet system image if only an older AVD or simulator exists) so the filmed app is always showcased on the latest OS generation across phones, foldables, and tablets. Capture real OS chrome and native system surfaces (permission prompts, share sheets, notifications, system settings) directly on a headless throwaway simulator/emulator rather than mocking mobile/tablet chrome in HTML/SVG. Pin an explicit device ID (`<udid>` / `-s emulator-<port>`) so personal devices or connected physical phones are never touched; never background `xcrun simctl io <udid> recordVideo` with `&` in a non-interactive shell (POSIX ignores `SIGINT` on background jobs and leaves the recorder locked — spawn it directly from Node/Python and stop with `SIGINT`); normalize VFR simulator/emulator MP4 recordings to constant-frame-rate PNG sequences (`ffmpeg -i shot.mp4 -vf fps=<fps> ...`) before Blender, and shut down the simulator/emulator in cleanup.
  - **On non-host desktop OSes** (e.g. Windows or Linux when rendering from macOS): do not drop OS chrome to go fullscreen — use authentic OS reference captures, sprites, and official app icons instead of rough hand-drawn SVG approximations.
  - Background windows should feel organically lived-in — large, varied in
    size, stacked and overlapping each other **underneath** the foreground app
    so only natural slices, corners, or headers peek out or clip off screen
    edges (never arrange them in tidy side columns or symmetric grids framing
    the app; keep only the target app — and an optional small floating
    picture-in-picture — on top). Never capture real private messaging apps or
    personal accounts unless 100% of visible content is replaced/synthetic;
    open any public web pages only in an isolated throwaway profile with clean
    tabs, always pull the latest current item when live public media or feeds
    appear (never stale or dated titles), and verify zero leaked personal data
    or temp paths in both visible text and `<input>`/`<textarea>`
    `placeholder`/`value` attributes.

Cut the footage into shots: `shots/<name>/edit/` holds the frames of each, and
`cuts.json` lists them in film order.

Write the capture report: the **real-vs-reproduced table** (one row per
beat: the beat, real or reproduced, how it was obtained), and the privacy
list with what was neutralised and how.

Done when `reel-contact-sheet --stage edit --out edit-sheet.jpg` (or
`storyboard.jpg`) exits 0 and the report has a row for every beat.

### 4. Capture review gate (edit contact sheet)

Show the user the post-capture edit contact sheet, the real-vs-reproduced table
and the privacy list, and ask for approval. Alongside the pre-capture drawn
storyboard, this is the cheap place for corrections about the captured footage:
a missing step found here costs a capture; found after the final render, it
costs the render again.

Until the gate is passed, render single test frames only.

Done when the user has approved all three, and every privacy item is
`approved` or `neutralised`.

### 5. Scene

Build the scene the look describes: the brief's device models at real scale
and in the brief's colours, the look's studio and light, each screen showing
its footage. Collect the author and licence of every third-party asset into
the brief's `credits` as it comes in.

- **Polarity contrast & non-white bright rooms:** pair bright studios with dark
  UI themes and dark/moody studios with light UI themes so the screen pops.
  Never render a bright studio as a sterile blown-out white void — give walls
  mid-light architectural colour (`Y ~ 145–195`), tactile surface texture, and
  directional light-and-shadow modelling (`<= 2%` of pixels above `230/255`),
  converting sRGB hex colours to linear before feeding shaders.
- **Screen shader & EEVEE stability:** in Cycles, use `configure_screen_material`
  (`MixShader(Emission(tex), Glossy(white, coat_roughness), Fresnel(coat_ior))`)
  rather than a black-base `Principled BSDF` so Cycles populates the UI texture
  into the `Denoising Albedo` AOV and OIDN keeps fine UI typography razor sharp
  while preserving physical AR Fresnel reflections. Never wire the screen
  texture into diffuse `Base Color` (displays emit light through dark glass
  rather than scattering studio lights diffusely). Hide opaque or overly
  reflective glass overlay meshes, keep ambient world strength restrained
  (`<= 0.18`), and angle key lights off or behind the screen normal. In EEVEE,
  disable screen-space raytracing (`use_raytracing = False`,
  `use_shadow_jitter_viewport = False`) and use deterministic direct area lights
  with `taa_render_samples >= 64` to avoid temporal edge flicker.
- **Tone mapping & per-polarity calibration:** verify that the chosen
  `view_settings.look` exists in the installed Blender version instead of
  silently swallowing `TypeError` (in Blender 5.x, `"AgX - Medium Contrast"`
  does not exist and falls back to flat washed-out `"None"` — use
  `"AgX - Medium High Contrast"`, `"AgX - High Contrast"`, or `"AgX - Punchy"`).
  Calibrate emission and exposure to the UI theme without favouring one
  polarity (`Emission Strength ~ 1.0–1.05` for dark UI; `~ 0.78–0.86` with
  `exposure <= 0` for bright light UI). Under AgX, keep `target_cam_emission`
  around `1.15–1.30` on dark UIs with bright pastel or accent widgets (meters,
  chips, active controls) so saturated colors do not blow out into AgX's
  highlight desaturation curve.
- **Screen aspect-ratio parity & zero pillarbox gutters:** verify captured
  frames match the device's native pixel dimensions and assert
  `|tex_ar - mesh_ar| / mesh_ar <= 4%` before rendering. Never allow a guest
  recorder to downscale or pillarbox a tall phone display into 16:9 with black
  left/right gutters.
- **Clean floor contact (no boxy cradle/dock behind mobile devices):** rest
  upright phones and tablets directly on the studio floor slab — do not stack
  stepped plinths, cradles, or rear ledges immediately behind a phone where
  they read like a charging dock.

Done when a test frame of each device shows its screen upright, unmirrored
and filling the glass, a pixel sampled on a white area of the interface
matches the look's colour rule, and quantitative luminance checks confirm crisp
blacks (`p1 <= 20`, dark-UI screen median `Y <= 48`) and sculpted bright walls
(`<= 2%` above `230/255`).

### 6. Shots

Give each shot of the cut list its camera, within the look's lens and motion
limits, and save it as `shots/<name>/shot.blend`: the scene, that shot's
footage on the screens, frames 1 to the shot's length.

**UI-first framing & close-up anchor**, per shot: **the star is the app/UI/feature,
not the device or room** — frame close enough that the active UI fills ~75–90% of
the frame and every control, text line, popover, or code block reads effortlessly
even on a mobile feed. Never pull back to show the full chassis, all four bezel
edges, stand, or large walls if it shrinks the UI — AND at the same time, even on
the tightest macro push-ins, keep at least one hardware bezel edge/corner, a thin
strip of studio backdrop (~8–12%), and OS chrome anchored in frame across every
shot (verify projected screen corners via `world_to_camera_view` or test stills)
so close-ups never collapse into raw frameless 2D crops.

**Pre-render critique & legibility check**, per shot: before launching a full
multi-frame render, render 1–2 representative hero frames at full (or 50%+)
delivery resolution and inspect them both visually and quantitatively. Confirm
the action reads cleanly at frame size (controls clicked, text typed, code
scanned), screen-vs-room contrast holds with zero glare veil or whiteout, and
no UI text or paths leak. Reframe or adjust lighting until every test still
passes.

Done when every shot has a saved `shot.blend` and a test frame that passes the
legibility and contrast checks.

### 7. Animatic

Render every shot with the brief's `engine.draft` at the look's animatic
settings (optionally passing `--step <n>`, e.g. `--step 2` for a 30 fps draft of
a 60 fps shot), assemble, and show the user the film:

```sh
reel-render-shot --shot shots/<name> --blend shots/<name>/shot.blend \
  --frames <n> --engine <draft engine> --samples <n> --percent <n> [--step 2]
reel-assemble --out animatic.mp4 [--step 2]
reel-contact-sheet --out animatic-sheet.jpg [--step 2]
```

The animatic is judged for story, order, framing and rhythm; its light and
colour are the draft engine's.

Done when the user has approved the animatic.

### 8. Final render

Before starting, measure: the size of one final frame times the film's
frames fits the free disk twice over, and the time of one final frame times
the film's frames is told to the user.

Render each shot with the brief's `engine.final` at the look's final
settings, in the background, one shot at a time, with `--fresh` so that no
frame of the animatic survives:

```sh
reel-render-shot --fresh --shot shots/<name> --blend shots/<name>/shot.blend \
  --frames <n> --engine <final engine> --samples <n>
```

`reel-render-shot` restarts a Blender that the system killed and resumes at
the first missing frame. While rendering, it streams live frame progress
automatically (standard OSC `9;4` on TTY terminals, or structured
`PINE_PROGRESS` JSON lines with frame count, label, and ETA whenever
`PINE_BOARD_TASK` is set). Always render through it (never a hand-written
`blender -a` loop), and wait on its last line: `<name> DONE`, or
`<name> FAILED` with the count it reached and the log to read. Stop a render
by its process id.

**Distributed / render-farm frame slicing (optional):** to split a heavy shot
across multiple machines (each worker needs only Blender matching `major.minor`
and Node 22.18+, no project repo or secrets), pack the shot into one portable
archive (`shot.blend` with packed textures + external movies/sequences copied to
`//media/`), render non-overlapping `--start`/`--end` ranges on workers, and
merge the verified chunks back into `shots/<name>/graded/`:

```sh
# On the host machine:
reel-bundle pack --blend shots/<name>/shot.blend --out <name>-bundle.tar \
  --frames <n> --engine cycles --samples <n> --chunk 60

# On each worker (cached by bundle sha256; enforces Blender major.minor match):
reel-bundle render --bundle <name>-bundle.tar --start 1 --end 60 --out chunk-0001-0060.tar
reel-bundle render --bundle <name>-bundle.tar --start 61 --end 120 --out chunk-0061-0120.tar

# Back on the host machine (verifies per-frame sha256 and completeness):
reel-bundle merge --shot shots/<name> --frames <n> chunk-*.tar
```

`reel.render-frames.py` automatically enables an available Cycles GPU backend
when headless Preferences have none configured, and enables deterministic
per-frame animated seeds so chunks rendered across homogeneous GPUs seam cleanly
(when mixing dissimilar GPU architectures such as Apple Silicon Metal and
NVIDIA/CPU, assign whole shots per worker rather than splitting mid-shot).

Done when every shot of the cut list has printed `DONE`.

### 9. Assemble and review

```sh
reel-assemble --out <output>.mp4
reel-contact-sheet --out sheet.jpg
```

`reel-assemble` checks every shot's frame count against the cut list and
writes the film only when all match; a refusal names the shots to render
again. The end card is a shot like any other, last in the cut list. For a
direct 2D delivery (without Blender), pass `--stage edit` (with optional
`--size`, `--pad`, `--bg`) and inspect `reel-contact-sheet --stage edit --out sheet.jpg`.

**Audio & subtle foley/SFX (optional, enabled whenever sound adds signal):**
films may be delivered silent or with a stereo AAC 48 kHz audio track. Whenever
the showcased feature produces sound (voice/TTS playback, alerts, audio UI) or
benefits from subtle tactile feedback (keystrokes, taps, clicks, soft UI cues),
capture the real application audio when possible and/or add clean SFX aligned to
interaction timestamps. When the product's brand repository or design system
provides canonical sound-design tokens, a one-shot SFX kit, or a procedural cue
generator, consume those brand primitives rather than hand-rolling ad-hoc
per-film SFX scripts; otherwise source royalty-free (CC0) or procedurally
synthesize them. Keep every UI/foley SFX (clicks, taps, keyboard keystrokes,
toggles) **muted, damped, low-pitched, and discreet** — warm soft low-frequency
thud (`~180–600 Hz`), strict low-pass rolloff (`<= 1 kHz`), quiet peak level
(`-24` to `-20 dBFS`, sitting well underneath speech), never sharp, bright,
clicky, or metallic. Mix conservatively (loudness-normalized, never overpowering
or clipping, and avoid auto-gaining limiters on quiet SFX-only stems), and when
compiling multiple clips into a single video preserve audio streams by padding
silent clips/cards with silence and applying short audio crossfades matching the
video transitions.

Look at the sheet: each row is a shot, and the last tile of a row with the
first tile of the next are the two sides of a cut. Then inspect **at least two
full-resolution frames extracted directly from `<output>.mp4`** (tiny contact
sheet tiles hide milky blacks, glare bands, and soft text) both visually and
quantitatively (black floor `p1 <= 20`, dark-UI screen median `Y <= 48`, bright
studio walls sculpted in `Y ~ 145–195` with `<= 2%` above `230/255`). If your
file-read tool offloads image responses to disk instead of displaying pixels
inline (for example on external or ACP model runners), **never** approve visual
QA on `ffprobe` or luminance metrics alone — always delegate visual inspection
of pre-render test stills, raw capture headers, `sheet.jpg`, and full-resolution
MP4 frames to a native-vision subagent before rendering or delivering. When
compositing hybrid mobile WebView captures with OS chrome, never inject fake
`position: fixed; top: 0` status-bar overlays into the captured DOM (portaled
sheets and drawers can silently sit underneath them and lose their headers);
capture the WebView at its inner OS viewport height and `vstack` authentic OS
bars outside the browser. Reject
visibly fake or hand-drawn OS chrome (cartoonish Dock/taskbar icons, invented
system widgets, or mock desktop apps on a host OS where real capture is
available; authentic cross-OS reference assets pass), and confirm via `ffprobe`
that the assembled MP4 matches `delivery.fps` (default `60`) with genuine
intermediate frames across animated transitions. Deliver
the film's path with its length, the credits, and the real-vs-reproduced table.

Done when the film exists, you have looked at every row and every cut of the
sheet plus full-resolution frames extracted from the final MP4, each `credits`
entry has its author and licence, and the delivery matches the brief's
`delivery`.

## Corrections

- **Name the film first.** When feedback says "the beginning" or "that shot"
  and several films or versions are open, say which film and which shot you
  take it to mean before rendering anything.
- **A shot changed**: rebuild its `edit/` and `shot.blend`, pass its
  legibility check, render it with `--fresh`, assemble. The other shots keep
  their frames.
- **Order or length changed**: edit `cuts.json`, render the shots whose
  length changed, assemble.
- **The story changed** (a beat added, an elision withdrawn): update the
  brief and return to step 2. The storyboard gate is passed again before any
  render longer than a test frame.
- **Record versions, full parameters, and review round-trips**: whenever a
  film is logged in a gallery, handoff note, or release index, keep a
  collapsible `<details>` table of contents at the top of each file when the
  host lacks a native outline (such as GitHub Gist, using GFM task-list items
  `- [x]` / `- [ ]` so native checkboxes replace `<li>` bullets and heading
  anchors that preserve `_`). Start each entry video-first directly under its
  heading (linking the featured change/PR directly in the heading to avoid
  redundant date/release/link bullets): when the host strips `<video>` tags and
  renders raw `.mp4` URLs as plain text links (as GitHub Gist does), embed the
  clickable preview GIF pointing to the HD MP4 and omit any separate raw MP4
  URL bullet. Format social copy as a Markdown blockquote with an em-dash
  citation (`— [X](...) · [LinkedIn](...)`), and present author(s), the concise
  beat-by-beat scenario prompt used to drive the film, and all creative/render
  settings (mode, device, theme, polarity, look/backdrop, surface, lighting,
  camera move, resolution, fps, duration, render engine/samples) in a compact
  2-column Markdown table (`| Parameter | Value |`) followed directly by a
  fenced `bash` code block holding the complete invocation (giving a 1-click
  copy button while keeping the parameters scannable in the table above). Omit the `<details>` history
  block for clean first-shot deliveries (1 version, no notable review
  round-trip); whenever `>= 2` versions exist, keep an append-only `<details>`
  block listing every published revision (`v1`, `v2`, ...) with timestamp,
  immutable asset link, and the QA reviewer verdicts or owner critiques that
  drove each round-trip (or a concise `<details>` review note when a 1-version
  film had a notable pre-render QA fix or post-release critique, without
  duplicating its asset link).

## Compilation title cards & adaptive palettes (optional)

Keep individual feature reels **title-free** (product UI from frame 0 for immediate visual hooks and clean composability). Add title cards only at multi-reel compilation time:

- **Short-side motion typography & safe areas**: anchor all card type sizes to the short side `S = min(width, height)` with a metadata floor `>= 0.035 * S` (`>= 25px` at 720p, `>= 38px` at 1080p) so labels remain readable on mobile feeds. Budget copy at `~3 words/sec` (max 2 lines per block) and honor format title-safe zones (`90%` box on `16:9`, `6%` uniform margins on `1:1`/`4:5`, and universal vertical organic box `top 11.5%`, `bottom 22%`, `left 6%`, `right 12%` on `9:16` to clear social overlays). Never clip pixel-grid or geometric wordmarks vertically on static cards.
- **Readable title-card dwell time (transition-compensated)**: cross-fades (`~0.42 s` on each side) consume `~0.84 s` of every intertitle, so a cramped fixed `1.7 s` card leaves `< 1 s` of fully opaque text — unreadable for multi-word feature headlines. Size per-feature intertitles adaptively from word count: `hold = clamp(0.7 + words / 3.5, 1.9, 3.6)` seconds of fully opaque reading time **plus** `2 * transitionSec` fade overhead (`~2.8–4.4 s` total segment), and give intro/outro cards `>= 2.8 s` total (`~2.4 s` clean hold after a single fade).
- **Studio-to-palette seed extraction, neutral alignment & HCT harmony (Google MCU)**: when deriving a companion title-card palette from one or more 3D device reels, pool pixels equally across clips over only the outer `10-12%` peripheral studio border with a mid-light tone gate (`Y in [110, 235]`, relaxing to `[30, 235]` for dark studios) so dark inner UI and bezels do not contaminate the wall hue. Quantize with `@material/material-color-utilities` `QuantizerCelebi.quantize(pixels, 128)` and score with two-pass `Score.score`: pass a sentinel `fallbackColorARGB` and retry with `filter: false` when low-chroma architectural plaster (`C < 5`) would otherwise fall back to `#4285f4`. Keep surface `neutral` anchors hue-aligned with the studio wall seed (`<= 12-25°` HCT delta, or `C < 10`) — never pick a contrasting warm desk material as `neutral` against a cool wall. Arbitrate accent harmony in perceptual HCT space by backdrop chroma `C`: `C < 10` (achromatic) -> `aligned`, `10 <= C < 42` (muted mineral/plaster where ton-sur-ton washes out) -> `expressive` (M3 `H+240°` counterpoint accent on the studio-anchored ground), `C >= 42` (already vivid) -> `analogous` (`+30°`), with explicit overrides (`aligned`, `analogous`, `expressive`, `split-complementary`, `complementary`, `complementary-full`, `triadic`).
- **Title-card polarity contrast (double inversion)**: apply the same polarity-contrast rule used between studio and UI to compilation title cards using the measured peripheral studio backdrop luminance (`Y` Q75, `0-255`): bright studios (`Y >= 128`, paired with dark hero UI) take **Dark** title cards; dark/moody studios (`Y < 128`, paired with light hero UI) take **Light** title cards. By double inversion, card polarity matches the dominant `75-90%` product UI on screen — preventing grey-taupe mid-frames during cross-fades and bright flashes while preserving crisp rhythm against the studio backdrop.
- **Static card assembly & YouTube delivery**: when feeding looped title-card PNGs into `ffmpeg` `xfade`, always pass `-framerate <fps>` *before* `-loop 1 -i card.png` so `ffmpeg` does not default to 25 fps and truncate tail frames. For Cycles masters on local GPUs, prefer **`1080p60` (`1920x1080`, `60 fps`, `24-32` samples with adaptive sampling and GPU OpenImageDenoise `denoising_use_gpu = True`, enabled automatically by `reel.render-frames.py`)** encoded as **10-bit HEVC (`libx265 -tag:v hvc1 -preset slow -tune grain -crf 8`, explicit BT.709 `yuv420p10le`)** so dark UI gradients stay completely free of 8-bit banding and CTU blocks, even across compilation re-encodes. Keep the 10-bit HEVC master for YouTube (or upscale at compilation time with `:flags=lanczos`), and transcode to 8-bit H.264 (`-tune grain`) only at upload time for platforms that require H.264 (such as X and LinkedIn).
- **MP4 chapters & clickable timestamps**: embed standard MP4 chapters into multi-reel compilations via a `;FFMETADATA1` file (`-f ffmetadata -i chapters.ffmeta` with `-map_metadata <idx> -map_chapters <idx>`) where Chapter 1 starts at `0:00` covering Intro + Feature 1 (never a `< 10 s` standalone intro chapter, which disables YouTube seek-bar chapters) and Chapters 2..N start at each feature's intertitle card using exact `xfade`-adjusted offsets, and output a matching newline-separated timestamp list (`0:00 ...`, `0:14 ...`, `Math.floor` seconds so seeking lands on or just before each chapter) for native YouTube seek-bar chapters (`>= 3` chapters, `>= 10 s` each) and clickable video timestamps in social posts (omitting them automatically when a platform's character budget is exceeded).

## An external scripts archive

The Blender side of steps 5 and 6 and the capture tooling of step 3 are
written per film, or come from an archive of scripts the user has:
`reel-config set scripts <folder>` records it, `reel-doctor` reports it, and
a brief's `reel_scripts` names another for one film. The one this skill was
built around is `blender-device-reel` by Paul (0xca0a on X), shared
privately and kept outside this repository: its `SKILL.md` lists its scripts.
Read a script before its first run. Where the archive's own workflow and this
file disagree, this file's steps and the brief's look decide.

With it, a final shot is rendered and graded by the archive's own pair of
scripts:

```sh
reel-render-shot --fresh --shot shots/<name> --blend shots/<name>/shot.blend \
  --frames <n> --engine cycles --samples <n> \
  --script <scripts>/blender/render.py --grade <scripts>/grade.sh
```
