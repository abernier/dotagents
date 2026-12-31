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
// per try, and emits live frame progress while rendering (structured
// `PINE_PROGRESS` when `PINE_BOARD_TASK` is set, or standard OSC `9;4` on a
// TTY). How to run it: "8. Final render" in this skill's SKILL.md.
import { spawn } from "node:child_process";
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

const HELP = `Usage: reel-render-shot --shot <dir> --blend <file> (--frames <n> | --start <n> --end <n>) --engine <eevee|cycles> --samples <n> [options]

Render one shot (or one frame range of a shot) with a headless Blender,
resuming and retrying until it holds exactly its frames; a shot that ends
with any other number of frames fails and is never graded.

  --shot <dir>              the shot's folder, shots/<name> (required)
  --blend <file>            the saved Blender file of this shot (required)
  --frames <n>              the shot's length in the cut list (required unless --end is given)
  --start <n>               first frame to render (default: 1)
  --end <n>                 last frame to render (default: --frames)
  --engine <engine>         eevee or cycles (required)
  --samples <n>             render samples per pixel (required)
  --percent <n>             resolution, in percent of the file's (default: 100)
  --step <n>                render every nth frame, e.g. 2 for a 30 fps draft of a 60 fps shot (default: 1)
  --retries <n>             how many times each step may be started (default: 6)
  --fresh                   empty the shot's (or slice's) raw and graded frames first
  --script <file>           a Blender script to render with, in place of the skill's own; needs --grade
  --grade <file>            a shell script that grades <raw> into <graded>; needs --script
  --raw-ext <ext>           the raw frames' extension, with --script (default: exr)
  --require-blender <ver>   abort unless Blender matches this major.minor version (e.g. 5.2)
  --blender <path>          the Blender executable (default: $BLENDER, then PATH's)`;

/** Keeps a Mac awake for as long as the command it runs. */
const CAFFEINATE = "/usr/bin/caffeinate";

/**
 * Extracts the integer frame number from a frame file name such as `0061.png`.
 *
 * @param filePath Path to a frame file.
 */
function frameNumberOf(filePath: string) {
  const stem = basename(filePath).replace(/\.[^.]+$/, "");
  if (!/^\d+$/.test(stem)) return undefined;
  return Number.parseInt(stem, 10);
}

/**
 * Removes every file directly in a folder, or only the files whose frame
 * number is in `onlyFrames` when rendering a slice.
 *
 * @param directory The folder.
 * @param onlyFrames Optional set of frame numbers to remove.
 */
function emptyDirectory(directory: string, onlyFrames?: Set<number>) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (onlyFrames) {
      const n = frameNumberOf(entry.name);
      if (n === undefined || !onlyFrames.has(n)) continue;
    }
    rmSync(join(directory, entry.name));
  }
}

/**
 * Spawns one command with stdout/stderr appended to `log` and resolves with
 * its exit code, signal, or spawn error message while running `onTick`
 * periodically.
 */
function runAttempt(
  command: string,
  args: string[],
  environment: NodeJS.ProcessEnv,
  logPath: string,
  pollMs: number,
  onTick?: () => void,
): Promise<string | number | null> {
  return new Promise((resolveExit) => {
    const log = openSync(logPath, "a");
    let settled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const finish = (exit: string | number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      closeSync(log);
      resolveExit(exit);
    };
    const child = spawn(command, args, {
      stdio: ["ignore", log, log],
      env: environment,
    });
    if (onTick) {
      timer = setInterval(onTick, pollMs);
      timer.unref();
    }
    child.on("error", (error) => finish(error.message));
    child.on("close", (code, signal) => finish(signal ?? code));
  });
}

/**
 * Emits live frame progress when requested: structured `PINE_PROGRESS` lines
 * under `PINE_BOARD_TASK`, or standard terminal OSC `9;4` on a TTY (or
 * `REEL_PROGRESS_OSC=1`). Stays silent on plain non-TTY pipes.
 */
function createProgressReporter(
  label: string,
  frames: number,
  initialCount: number,
  env: NodeJS.ProcessEnv,
) {
  const structured = Boolean(env.PINE_BOARD_TASK);
  const osc =
    !structured &&
    (Boolean(process.stdout.isTTY) || env.REEL_PROGRESS_OSC === "1");
  const active = structured || osc;
  const startedAt = Date.now();
  let lastCount = -1;

  return {
    active,
    emit(current: number) {
      if (!active || current === lastCount) return;
      lastCount = current;
      const clamped = Math.max(0, Math.min(frames, current));
      if (structured) {
        const rendered = current - initialCount;
        const remaining = Math.max(0, frames - clamped);
        const elapsedSec = (Date.now() - startedAt) / 1000;
        const payload: Record<string, unknown> = {
          current: clamped,
          total: frames,
          unit: "frames",
          label,
        };
        if (rendered > 0 && remaining > 0 && elapsedSec > 0) {
          payload.etaSec = Math.max(
            0,
            Math.round((elapsedSec / rendered) * remaining),
          );
        }
        process.stdout.write(`PINE_PROGRESS ${JSON.stringify(payload)}\n`);
      } else if (osc) {
        const pct = Math.max(
          0,
          Math.min(100, Math.round((clamped / frames) * 100)),
        );
        process.stdout.write(`\x1b]9;4;1;${pct}\x07`);
      }
    },
    clear() {
      if (osc) process.stdout.write("\x1b]9;4;0\x07");
    },
  };
}

/**
 * Runs one step again until its folder holds enough frames or the tries run
 * out, printing a line per try and reporting live frame progress.
 *
 * @param step What to run and how to count its result.
 */
async function untilComplete(step: {
  label: string;
  command: string[];
  environment: NodeJS.ProcessEnv;
  log: string;
  count: () => number;
  frames: number;
  retries: number;
}) {
  const rawPoll = Number(step.environment.REEL_PROGRESS_POLL_MS);
  const pollMs =
    Number.isFinite(rawPoll) && rawPoll >= 20 ? Math.round(rawPoll) : 1000;
  const initialCount = step.count();
  const progress = createProgressReporter(
    step.label,
    step.frames,
    initialCount,
    step.environment,
  );
  const report = () => progress.emit(step.count());

  try {
    if (initialCount < step.frames) report();
    for (
      let attempt = 1;
      step.count() < step.frames && attempt <= step.retries;
      attempt++
    ) {
      const [command, ...args] = existsSync(CAFFEINATE)
        ? [CAFFEINATE, "-i", ...step.command]
        : step.command;
      const exit = await runAttempt(
        command,
        args,
        step.environment,
        step.log,
        pollMs,
        progress.active ? report : undefined,
      );
      const count = step.count();
      progress.emit(count);
      console.log(
        `${step.label} try ${attempt} exit ${exit} frames ${count}/${step.frames}`,
      );
    }
    return step.count();
  } finally {
    progress.clear();
  }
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
      start: { type: "string" },
      end: { type: "string" },
      engine: { type: "string" },
      samples: { type: "string" },
      percent: { type: "string", default: "100" },
      step: { type: "string", default: "1" },
      retries: { type: "string", default: "6" },
      fresh: { type: "boolean" },
      script: { type: "string" },
      grade: { type: "string" },
      "raw-ext": { type: "string", default: "exr" },
      "require-blender": { type: "string" },
      blender: { type: "string" },
    },
  },
  async (values) => {
    const blend = required(values, "blend");
    const rawFrames = text(values, "frames");
    const rawStart = text(values, "start");
    const rawEnd = text(values, "end");
    if (rawFrames === undefined && rawEnd === undefined) {
      throw new UsageError("--frames (or --end) is required");
    }
    const isSlice = rawStart !== undefined || rawEnd !== undefined;
    const frames =
      rawFrames !== undefined
        ? wholeNumber("--frames", rawFrames, 1)
        : wholeNumber("--end", rawEnd!, 1);
    const startFrame =
      rawStart !== undefined ? wholeNumber("--start", rawStart, 1) : 1;
    const endFrame =
      rawEnd !== undefined ? wholeNumber("--end", rawEnd, 1) : frames;
    if (endFrame < startFrame) {
      throw new UsageError(
        `--end (${endFrame}) must be greater than or equal to --start (${startFrame})`,
      );
    }
    if (rawFrames !== undefined && endFrame > frames) {
      throw new UsageError(
        `--end (${endFrame}) cannot exceed --frames (${frames})`,
      );
    }
    const samples = wholeNumber("--samples", required(values, "samples"), 1);
    const percent = wholeNumber("--percent", required(values, "percent"), 1);
    const frameStep = wholeNumber("--step", required(values, "step"), 1);
    const retries = wholeNumber("--retries", required(values, "retries"), 1);
    const expectedFrameSet = new Set<number>();
    for (let f = startFrame; f <= endFrame; f += frameStep) {
      expectedFrameSet.add(f);
    }
    const expectedFrames = expectedFrameSet.size;
    const engine = required(values, "engine");
    if (engine !== "eevee" && engine !== "cycles") {
      throw new UsageError(`--engine: expected eevee or cycles, got ${engine}`);
    }
    const script = text(values, "script");
    const grade = text(values, "grade");
    if (Boolean(script) !== Boolean(grade)) {
      throw new UsageError("--script and --grade go together");
    }
    const requireBlender = text(values, "require-blender");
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
      emptyDirectory(raw, isSlice ? expectedFrameSet : undefined);
      emptyDirectory(graded, isSlice ? expectedFrameSet : undefined);
    }

    const rawExtension = `.${required(values, "raw-ext").replace(/^\./, "").toLowerCase()}`;
    const countIn = (directory: string, extensions: string[]) => {
      const files = framesIn(directory, extensions);
      if (!isSlice) return files.length;
      return files.filter((file) => {
        const n = frameNumberOf(file);
        return n !== undefined && expectedFrameSet.has(n);
      }).length;
    };
    const countRaw = () => countIn(raw, [rawExtension]);
    const countGraded = () => countIn(graded, STAGE_EXTENSIONS.graded);
    const step = {
      environment: {
        ...process.env,
        REEL_ENGINE: engine,
        REEL_SAMPLES: String(samples),
        REEL_FRAME_STEP: String(frameStep),
        REEL_FRAME_START: String(startFrame),
        REEL_FRAME_END: String(endFrame),
        ...(requireBlender ? { REEL_BLENDER_VERSION: requireBlender } : {}),
      },
      log: join(shot, "render.log"),
      frames: expectedFrames,
      retries,
    };
    const fail = (stage: string, count: number) => {
      console.log(
        `${name} FAILED: ${stage} incomplete, ${count} of ${expectedFrames} frames, see ${step.log}`,
      );
      process.exitCode = 1;
    };
    const head = [blender, "-b", resolve(blend), "--python"];
    const settings = [String(percent), String(samples)];
    const rangeArg = isSlice ? `${startFrame}-${endFrame}` : String(frames);

    if (script && grade) {
      const rendered = await untilComplete({
        ...step,
        label: `${name} render`,
        command: [
          ...head,
          resolve(script),
          ...["--", raw, ...settings, `${startFrame}-${endFrame}`],
        ],
        count: countRaw,
      });
      if (rendered !== expectedFrames) return fail("render", rendered);
      await untilComplete({
        ...step,
        label: `${name} grade`,
        command: ["sh", resolve(grade), raw, graded],
        count: countGraded,
      });
    } else {
      await untilComplete({
        ...step,
        label: `${name} render`,
        command: [
          ...head,
          join(skill, "reel.render-frames.py"),
          ...[
            "--",
            graded,
            ...settings,
            rangeArg,
            engine,
            ...(frameStep > 1 ? [String(frameStep)] : []),
          ],
        ],
        count: countGraded,
      });
    }

    if (countGraded() !== expectedFrames) return fail("graded", countGraded());
    const rangeNote =
      isSlice || frameStep > 1
        ? ` (${startFrame}..${endFrame}${frameStep > 1 ? ` step ${frameStep}` : ""})`
        : "";
    console.log(
      `${name} DONE: ${expectedFrames} graded frames${rangeNote} in ${graded}`,
    );
  },
);
