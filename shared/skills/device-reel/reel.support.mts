// What the reel commands' tests share: a scratch film, each command reached
// as a caller reaches it, and frames small enough to make by hand.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const skill = dirname(fileURLToPath(import.meta.url));

/** A fresh scratch directory, far from the harness checkout. */
export function scratchDirectory() {
  return realpathSync(mkdtempSync(join(tmpdir(), "device-reel-")));
}

/**
 * Builds a runner for one command, reached through a symlink as the harness
 * installer puts it on PATH, from a scratch working directory. Its settings
 * file is `.reel/reel.json` in that directory, so its private looks and its
 * fetched looks live there too: no test reads the settings or the looks of
 * whoever runs it.
 *
 * @param name The command, as named in the skill's bin.
 * @param cwd The working directory to run it from.
 */
export function command(name: string, cwd: string) {
  const executable = link(name, cwd);
  return (args: string[] = [], env: NodeJS.ProcessEnv = {}) =>
    spawnSync(executable, args, {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
      env: environment(cwd, env),
    });
}

/**
 * The same runner, leaving the test's own event loop free: for a command
 * that talks to a server the test runs.
 *
 * @param name The command, as named in the skill's bin.
 * @param cwd The working directory to run it from.
 */
export function commandAsync(name: string, cwd: string) {
  const executable = link(name, cwd);
  return (args: string[] = [], env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (done) => {
        const child = spawn(executable, args, {
          cwd,
          timeout: 60_000,
          env: environment(cwd, env),
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("close", (status) => done({ status, stdout, stderr }));
      },
    );
}

/**
 * Links a command into a working directory, once.
 *
 * @param name The command.
 * @param cwd The directory.
 */
function link(name: string, cwd: string) {
  const executable = join(cwd, name);
  if (!existsSync(executable)) {
    symlinkSync(join(skill, "bin", name), executable);
  }
  return executable;
}

/**
 * The environment of a command under test: the settings of the scratch
 * directory, and none of the caller's overrides.
 *
 * @param cwd The working directory.
 * @param env The test's own changes.
 */
function environment(cwd: string, env: NodeJS.ProcessEnv) {
  return {
    ...process.env,
    REEL_CONFIG: join(cwd, ".reel", "reel.json"),
    REEL_LOOKS: undefined,
    REEL_SCRIPTS: undefined,
    ...env,
  };
}

/**
 * One PNG chunk: length, type, data, checksum.
 *
 * @param type The four-letter chunk type.
 * @param data The chunk's bytes.
 */
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/**
 * A grey PNG, made without any image tool.
 *
 * @param width Its width in pixels.
 * @param height Its height in pixels.
 * @param grey Its one shade, 0 to 255.
 */
export function png(width: number, height: number, grey: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // bit depth; colour type, compression, filter and interlace stay 0
  // Each row is a filter byte, 0, then one byte per pixel.
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width, grey)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Writes the frames of one stage of one shot, numbered from 0001.
 *
 * @param film The film's directory.
 * @param shot The shot's name.
 * @param stage The stage's folder.
 * @param count How many frames to write.
 * @param size The frames' width and height.
 */
export function writeFrames(
  film: string,
  shot: string,
  stage: string,
  count: number,
  size: [number, number] = [16, 16],
) {
  const directory = join(film, "shots", shot, stage);
  mkdirSync(directory, { recursive: true });
  for (let frame = 1; frame <= count; frame++) {
    writeFileSync(
      join(directory, `${String(frame).padStart(4, "0")}.png`),
      png(size[0], size[1], (frame * 40) % 256),
    );
  }
  return directory;
}

/**
 * Writes a film's cut list.
 *
 * @param film The film's directory.
 * @param shots Each shot's name and length, in film order.
 * @param fps Frame rate (defaults to 60).
 */
export function writeCuts(film: string, shots: [string, number][], fps = 60) {
  writeFileSync(
    join(film, "cuts.json"),
    JSON.stringify({
      fps,
      shots: shots.map(([name, frames]) => ({ name, frames })),
    }),
  );
}

/** Why the tests that encode are skipped, or false when ffmpeg is here. */
export const noFfmpeg =
  spawnSync("ffmpeg", ["-version"]).status !== 0 && "ffmpeg is not installed";
