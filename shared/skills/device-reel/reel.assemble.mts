// reel-assemble: build the film from its graded shots, in the cut list's
// order. It first checks that every shot holds exactly the graded frames the
// cut list gives it, and encodes nothing otherwise. Exit 0 when the film is
// written, 1 when a shot is missing, short or long, or the encode failed, 125
// on bad arguments. Where it sits in the work: "The film on disk" and
// "9. Assemble and review" in this skill's SKILL.md.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { main, ReelError, required, text, UsageError } from "./reel.cli.mts";
import { filmFrames, readCuts, shotsDirectory } from "./reel.cuts.mts";

const HELP = `Usage: reel-assemble --out <film.mp4> [options]

Build the film from its graded shots, in the cut list's order, refusing a
film with a missing, short or long shot.

  --out <file>       the film to write, an .mp4 (required)
  --cuts <file>      the cut list (default: cuts.json)
  --shots <dir>      the shots folder (default: shots beside the cuts)
  --sequence <dir>   where the film-order links go (default: sequence beside the cuts)
  --audio <file>     a sound track; without it the film has no audio stream
  --crf <n>          x264 quality, lower is better (default: 18)`;

/**
 * Lays the film's frames out as one numbered sequence of links, replacing
 * the sequence of an earlier run.
 *
 * @param directory The sequence folder.
 * @param files The frames, in film order.
 */
function linkSequence(directory: string, files: string[]) {
  mkdirSync(directory, { recursive: true });
  for (const name of readdirSync(directory)) {
    if (/^\d{6}\.png$/.test(name)) unlinkSync(join(directory, name));
  }
  files.forEach((file, at) => {
    symlinkSync(
      file,
      join(directory, `${String(at + 1).padStart(6, "0")}.png`),
    );
  });
}

await main(
  {
    name: "reel-assemble",
    help: HELP,
    options: {
      out: { type: "string" },
      cuts: { type: "string", default: "cuts.json" },
      shots: { type: "string" },
      sequence: { type: "string" },
      audio: { type: "string" },
      crf: { type: "string", default: "18" },
    },
  },
  (values) => {
    const outPath = required(values, "out");
    const cutsPath = required(values, "cuts");
    const audio = text(values, "audio");
    if (extname(outPath) !== ".mp4") {
      throw new UsageError(`--out: expected an .mp4 file, got ${outPath}`);
    }
    if (audio && !existsSync(audio)) {
      throw new UsageError(`--audio: no file at ${audio}`);
    }
    const cuts = readCuts(cutsPath);
    const film = filmFrames(
      cuts,
      shotsDirectory(cutsPath, text(values, "shots")),
      "graded",
    );
    const files = film.flatMap((shot) => shot.files);

    const sequence = resolve(
      text(values, "sequence") ?? join(dirname(cutsPath), "sequence"),
    );
    linkSequence(sequence, files);

    // The encode goes to a file beside the target and takes its place only
    // once whole: a failed run leaves the previous film as it was.
    const out = resolve(outPath);
    const partial = join(dirname(out), `.partial-${process.pid}.mp4`);
    mkdirSync(dirname(out), { recursive: true });
    const encode = spawnSync(
      "ffmpeg",
      [
        ...["-loglevel", "error", "-y"],
        ...["-framerate", String(cuts.fps)],
        ...["-i", join(sequence, "%06d.png")],
        ...(audio ? ["-i", audio] : []),
        // x264 in 4:2:0 needs even dimensions; a scaled draft may be odd.
        ...["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2"],
        ...["-c:v", "libx264", "-preset", "slow"],
        ...["-crf", required(values, "crf")],
        ...["-pix_fmt", "yuv420p", "-movflags", "+faststart"],
        ...(audio ? ["-c:a", "aac", "-shortest"] : ["-an"]),
        partial,
      ],
      { encoding: "utf8" },
    );
    if (encode.error || encode.status !== 0) {
      rmSync(partial, { force: true });
      throw new ReelError(
        `ffmpeg failed, ${outPath} is unchanged: ${encode.error?.message ?? encode.stderr.trim()}`,
      );
    }
    renameSync(partial, out);

    const seconds = (files.length / cuts.fps).toFixed(2);
    console.log(
      `${outPath}: ${film.length} shots, ${files.length} frames, ${seconds} s at ${cuts.fps} fps, ${audio ? "with sound" : "no sound"}`,
    );
  },
);
