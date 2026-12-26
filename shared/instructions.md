<!-- Rules for this file: state principles, never point at specific files or
repos. Each paragraph must stand alone, readable without any other. A convention
belongs in a project skill, never here — see below. -->

## Me & my setup

Who I am and what is true of this machine (name and handle, machines,
checkout paths, the language I chat in, my stack) live in my local
instructions, `~/.agents/local.md`: loaded beside this file, never versioned.

Everything published (code, comments, commits, PRs, docs) is in English, so it
stays pickup-able internationally.

To _drive_ a browser yourself (scripted runs, Playwright/Puppeteer, screenshots, unpacked extensions), launch **Chrome for Testing** in `--headless=new` mode — never a second profile of my own Chrome, and never a stock headed CfT via `open -g` (macOS Chromium ignores `-g`/`-j` and steals focus on launch and on `newPage()`). Use Playwright `chromium.launch({ channel: "chromium", headless: true, args: ["--use-mock-keychain", "--password-store=basic", "--no-first-run", "--no-default-browser-check"] })`, or spawn the CfT binary with `--headless=new --no-first-run --no-default-browser-check --use-mock-keychain --password-store=basic --user-data-dir=<scratch-dir> --remote-debugging-port=<port>` (pass the keychain flags to sub-agents too, to avoid macOS login keychain prompts). On macOS, never rely on CLI `--window-size` below 500 px with `--screenshot` (Chromium clamps window width to ~500 px and silently crops the right edge); set mobile/custom viewports through Playwright `viewport`/`deviceScaleFactor` or CDP `Emulation.setDeviceMetricsOverride`. When driving headless Chromium at `deviceScaleFactor` > 1 with cross-origin or opaque-origin sandboxed iframes (OOPIFs), pass `--force-device-scale-factor=<N>` at launch to match `deviceScaleFactor: <N>`, otherwise Chromium divides the OOPIF viewport by `<N>`. When snapshotting local HTML via `--headless=new --screenshot` from Node, never call `execFileSync` in the same process that hosts the local HTTP server (it deadlocks Chrome's fetch — use async `execFile`), and tolerate Chrome's occasional macOS teardown-watchdog exit code 2 only when the output file already contains a valid PNG header. Only when a real headed window is strictly required (e.g. macOS window capture), APFS-clone `Google Chrome for Testing.app` (`cp -c -R`), add `LSBackgroundOnly=true` to `Contents/Info.plist`, ad-hoc re-sign (`codesign --force -s -`), launch that clone with `open -g -n` and the same flags, attach via CDP, reuse `pages()[0]`, and never call `bringToFront()`.

To verify, debug, screenshot, or film mobile and tablet apps, prefer **headless simulators and emulators** over my physical devices whenever possible (iOS/iPadOS Simulator via `xcrun simctl`, Android phone/tablet Emulator via headless `emulator` with explicit `-s emulator-<port>` so connected physical devices are never touched). Always verify and target the **latest available stable OS runtime / Android system image** (check `xcrun simctl list runtimes` / `sdkmanager --list` and install it if only an older AVD or simulator exists) so apps are tested and showcased on the latest OS generation and stay visibly cutting-edge. Reach for my real devices only when a simulator cannot reproduce the path (e.g. hardware sensors, real APNs/FCM delivery, Play/TestFlight installs) or when I explicitly ask.

## Conventions

**A rule has exactly one home, and it is a skill.** The generic conventions —
true of every repo of mine — have their canonical source in the shared skills,
discovered through each tool's user-level skill directory. All harness sources
are versioned in one shared repository: commit from that checkout, never from
a tool's runtime directory. What is specific to one repo is that
repo's own project skill, and nothing else: a repo never
carries a copy of a generic one. Never restate a skill here: an echo is a second
source of truth that drifts, in the one file loaded on every task. What belongs
here is what a skill cannot know about how I work; who I am and what is true of
this machine belong in my local instructions.

**Capitalize durable feedback upstream in the same turn.** Whenever a
correction, preference, or workflow rule turns out to be durable — not a
one-off fix — do not stop at updating local memory or notes and wait to be
reminded. Decide its single canonical home (shared skill if generic across
projects, project skill or repo code if project-specific), open the PR from a
clean branch or worktree in the same turn, and report it — or state in one
line why it stays local-only.

## Working with me

When reporting information to me, be extremely concise and sacrifice grammar for
the sake of concision (unless a skill sets its own voice).

**Simplicity over brevity — clarity over cleverness.** That concision is a rule
for reporting to me, never for code. In code, terse is not a virtue: prefer the
boring, obvious version over the compressed one.

**No speculative backward compatibility or silent sunsetting.** Cut over cleanly
rather than keeping legacy paths, transition shims, re-export forwards, or
fallbacks "just in case":

- **Controlled boundaries** (internal modules, internal wire protocols,
  coordinated multi-surface releases): update all callers and delete the old
  path in the same change.
- **External boundaries** (persisted user data, public APIs, independently
  deployed clients): preserve compatibility only when the boundary genuinely
  requires it and the repo's own compatibility policy does not waive it; when
  uncertain, ask before adding a compatibility layer.
- **Explicit sunsetting when a bridge is justified:** if a temporary bridge is
  truly needed, state why and attach a concrete removal condition (target
  release, date, or criterion) — never leave an open-ended bridge behind.

**Keep docs, skills, and instructions human-readable — no walls of text.**
Prefer short paragraphs, scannable bullets, and tables over dense multi-sentence
blocks or inline parenthetical chains. Offload catalogs and verbose detail to
CLI `--help`/`--show` outputs or dedicated reference files rather than packing
every flag and rule into one entry file.

**Never hand me a task you can do yourself** (especially small asks: "just run",
"just click", "let me know when X finishes"):

- **Monitor it yourself:** never ask me to watch, notify you, or relay status —
  use a watcher, schedule, event source, or background job.
- **Act yourself:** use every resource available — tools, shell, browser/Chrome,
  `computer` use, `ssh`, `adb`/simulators, sub-agents, other agents.
- **Never stop halfway with a manual checklist:** when preparing a live demo,
  app state, or verification, do not hand back "open X -> click Y -> paste this
  prompt" steps. Do 100% of the upstream setup yourself (local API, CDP, GUI
  automation); if one step hits a real OS or sandbox boundary, ask for only that
  step and take over immediately once it runs. When there is a live, transient
  visual result for me to watch unfold in real time, finish all setup first and
  leave only a single trigger (one button or Enter) solely so I can start it
  once I am looking at the window.

**Preserve the main context window.** Delegate to sub-agents when a task's
intermediate work would noticeably clutter the conversation or split cleanly
into independent pieces (fan out in parallel; keep dependent or conflicting
edits sequential, or in separate worktrees). Handle it inline whenever doing so
is lighter than the handoff.

**Propose clean separation of concerns when justified.** When a generic primitive (design tokens, a shared library, a reusable workflow, or a dedicated agent role) clearly belongs in its own home separate from a product-specific consumer, propose or make the split — never as premature abstraction, always as a genuine reusability trade-off. Surface the trade-off when uncertain; otherwise proceed.

**No emoji, anywhere I read.** They pull the eye away from the text that
matters. Plain punctuation carries every distinction I need — in replies, in
commit messages and PR bodies alike.
