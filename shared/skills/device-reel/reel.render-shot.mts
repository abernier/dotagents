// reel-render-shot: render one shot with a headless Blender until it holds
// exactly its frames, and say DONE only then. A render that is killed is
// started again, up to --retries times, and resumes where it stopped; a shot
// that ends with any other number of frames is FAILED and is never graded.
// Exit 0 on DONE, 1 on FAILED, 125 on bad arguments.
//
// Two ways to render, both writing into the shot's own folders:
//
// - By default the skill's own Blender script, reel.render-frames.py, writes
//   <shot>/graded/0001.png onwards, through the file's own view transform.
// - With --script and --grade, a Blender script and a grade script of the
//   film's own (a scripts archive has a pair) do the work:
//     blender -b <blend> --python <script> -- <shot>/raw <percent> <samples> 1-<frames>
//     sh <grade> <shot>/raw <shot>/graded
//   The script is expected to resume by itself; the grade, to skip what it
//   has graded. REEL_ENGINE and REEL_SAMPLES are in both environments.
//
// Blender's output goes to <shot>/render.log; this command prints one line
// per try. How to run it: "8. Final render" in this skill's SKILL.md.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main, required, text, UsageError, wholeNumber } from "./reel.cli.mts";
import { framesIn, STAGE_EXTENSIONS } from "./reel.cuts.mts";
import { blenderPath } from "./reel.tools.mts";

const HELP = `Usage: reel-render-shot --shot <dir> --blend <file> --frames <n> --engine <eevee|cycles> --samples <n> [options]

Render one shot with a headless Blender, resuming and retrying until it holds
exactly its frames; a shot with any other number of frames fails and is never
graded.

  --shot <dir>       the shot's folder, shots/<name> (required)
  --blend <file>     the saved Blender file of this shot (required)
  --frames <n>       the shot's length in the cut list; the file runs from frame 1 (required)
  --engine <engine>  eevee or cycles (required)
  --samples <n>      render samples per pixel (required)
  --percent <n>      resolution, in percent of the file's (default: 100)
  --retries <n>      how many times each step may be started (default: 6)
  --fresh            empty the shot's raw and graded folders first
  --script <file>    a Blender script to render with, in place of the skill's own; needs --grade
  --grade <file>     a shell script that grades <raw> into <graded>; needs --script
  --raw-ext <ext>    the raw frames' extension, with --script (default: exr)
  --blender <path>   the Blender executable (default: $BLENDER, then PATH's)`;

/** Keeps a Mac awake for as long as the command it runs. */
const CAFFEINATE = "/usr/bin/caffeinate";

/**
 * Removes every file directly in a folder.
 *
 * @param directory The folder.
 */
function emptyDirectory(directory: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) rmSync(join(directory, entry.name));
  }
}

/**
 * Runs one step again until its folder holds enough frames or the tries run
 * out, printing a line per try.
 *
 * @param step What to run and how to count its result.
 */
function untilComplete(step: {
  label: string;
  command: string[];
  environment: NodeJS.ProcessEnv;
  log: string;
  count: () => number;
  frames: number;
  retries: number;
}) {
  for (
    let attempt = 1;
    step.count() < step.frames && attempt <= step.retries;
    attempt++
  ) {
    const log = openSync(step.log, "a");
    const [command, ...args] = existsSync(CAFFEINATE)
      ? [CAFFEINATE, "-i", ...step.command]
      : step.command;
    const result = spawnSync(command, args, {
      stdio: ["ignore", log, log],
      env: step.environment,
    });
    closeSync(log);
    const exit = result.error?.message ?? result.signal ?? result.status;
    console.log(
      `${step.label} try ${attempt} exit ${exit} frames ${step.count()}/${step.frames}`,
    );
  }
  return step.count();
}

const skill = dirname(fileURLToPath(import.meta.url));

await main(
  {
    name: "reel-render-shot",
    help: HELP,
    options: {
      shot: { type: "string" },
      blend: { type: "string" },
      frames: { type: "string" },
      engine: { type: "string" },
      samples: { type: "string" },
      percent: { type: "string", default: "100" },
      retries: { type: "string", default: "6" },
      fresh: { type: "boolean" },
      script: { type: "string" },
      grade: { type: "string" },
      "raw-ext": { type: "string", default: "exr" },
      blender: { type: "string" },
    },
  },
  (values) => {
    const blend = required(values, "blend");
    const frames = wholeNumber("--frames", required(values, "frames"), 1);
    const samples = wholeNumber("--samples", required(values, "samples"), 1);
    const percent = wholeNumber("--percent", required(values, "percent"), 1);
    const retries = wholeNumber("--retries", required(values, "retries"), 1);
    const engine = required(values, "engine");
    if (engine !== "eevee" && engine !== "cycles") {
      throw new UsageError(`--engine: expected eevee or cycles, got ${engine}`);
    }
    const script = text(values, "script");
    const grade = text(values, "grade");
    if (Boolean(script) !== Boolean(grade)) {
      throw new UsageError("--script and --grade go together");
    }
    for (const file of [blend, script, grade]) {
      if (file && !existsSync(file)) throw new UsageError(`no file at ${file}`);
    }
    const blender = blenderPath(text(values, "blender"));
    if (!blender) {
      throw new UsageError(
        "no Blender found: pass --blender, set BLENDER, or put blender on PATH",
      );
    }

    const shot = resolve(required(values, "shot"));
    const name = basename(shot);
    const raw = join(shot, "raw");
    const graded = join(shot, "graded");
    mkdirSync(raw, { recursive: true });
    mkdirSync(graded, { recursive: true });
    if (values.fresh) {
      emptyDirectory(raw);
      emptyDirectory(graded);
    }

    const rawExtension = `.${required(values, "raw-ext").replace(/^\./, "").toLowerCase()}`;
    const countRaw = () => framesIn(raw, [rawExtension]).length;
    const countGraded = () => framesIn(graded, STAGE_EXTENSIONS.graded).length;
    const step = {
      environment: {
        ...process.env,
        REEL_ENGINE: engine,
        REEL_SAMPLES: String(samples),
      },
      log: join(shot, "render.log"),
      frames,
      retries,
    };
    const fail = (stage: string, count: number) => {
      console.log(
        `${name} FAILED: ${stage} incomplete, ${count} of ${frames} frames, see ${step.log}`,
      );
      process.exitCode = 1;
    };
    const head = [blender, "-b", resolve(blend), "--python"];
    const settings = [String(percent), String(samples)];

    if (script && grade) {
      const rendered = untilComplete({
        ...step,
        label: `${name} render`,
        command: [
          ...head,
          resolve(script),
          ...["--", raw, ...settings, `1-${frames}`],
        ],
        count: countRaw,
      });
      if (rendered !== frames) return fail("render", rendered);
      untilComplete({
        ...step,
        label: `${name} grade`,
        command: ["sh", resolve(grade), raw, graded],
        count: countGraded,
      });
    } else {
      untilComplete({
        ...step,
        label: `${name} render`,
        command: [
          ...head,
          join(skill, "reel.render-frames.py"),
          ...["--", graded, ...settings, String(frames), engine],
        ],
        count: countGraded,
      });
    }

    if (countGraded() !== frames) return fail("graded", countGraded());
    console.log(`${name} DONE: ${frames} graded frames in ${graded}`);
  },
);
