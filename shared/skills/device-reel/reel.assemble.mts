// reel-assemble: build the film from its graded shots (or directly from 2D
// screen footage with `--stage edit`), in the cut list's order. It first
// checks that every shot holds exactly the frames the cut list gives it, and
// encodes nothing otherwise. Exit 0 when the film is written, 1 when a shot is
// missing, short or long, or the encode failed, 125 on bad arguments. Where it
// sits in the work: "The film on disk" and "9. Assemble and review" in this
// skill's SKILL.md.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import {
  main,
  ReelError,
  required,
  text,
  UsageError,
  wholeNumber,
} from "./reel.cli.mts";
import { filmFrames, readCuts, shotsDirectory } from "./reel.cuts.mts";

const HELP = `Usage: reel-assemble --out <film.mp4> [options]

Build the film from its graded shots (or directly from 2D screen footage
with --stage edit), in the cut list's order, refusing a film with a
missing, short or long shot.

  --out <file>       the film to write, an .mp4 (required)
  --cuts <file>      the cut list (default: cuts.json)
  --shots <dir>      the shots folder (default: shots beside the cuts)
  --sequence <dir>   where the film-order links go (default: sequence beside the cuts)
  --stage <stage>    which frames to assemble: graded (default) or edit (2D)
  --size <WxH>       even canvas size for --stage edit (default: 1280x720)
  --pad <px>         padding around each frame for --stage edit (default: 32)
  --bg <color>       backdrop color for --stage edit (default: #0e1118)
  --audio <file>     a sound track; without it the film has no audio stream
  --crf <n>          x264 quality, lower is better (default: 18)`;

const COLOR = /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|[a-zA-Z]+)$/;

/**
 * Lays a list of frames out as one numbered sequence of links, replacing
 * the sequence of an earlier run.
 *
 * @param directory The sequence folder.
 * @param files The frames, in order.
 * @param extension The file extension (with leading dot) for every link.
 */
function linkSequence(directory: string, files: string[], extension = ".png") {
  mkdirSync(directory, { recursive: true });
  for (const name of readdirSync(directory)) {
    if (/^\d{6}\.[a-z0-9]+$/i.test(name)) unlinkSync(join(directory, name));
  }
  files.forEach((file, at) => {
    symlinkSync(
      file,
      join(directory, `${String(at + 1).padStart(6, "0")}${extension}`),
    );
  });
}

/**
 * Parses and validates `--size`, `--pad`, and `--bg` for 2D edit assembly.
 *
 * @param sizeRaw The `--size` option value.
 * @param padRaw The `--pad` option value.
 * @param bg The `--bg` option value.
 */
function parseCanvas(sizeRaw: string, padRaw: string, bg: string) {
  const match = /^(\d+)x(\d+)$/.exec(sizeRaw);
  if (!match) {
    throw new UsageError(`--size: expected WIDTHxHEIGHT, got ${sizeRaw}`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 2 || height < 2 || width % 2 !== 0 || height % 2 !== 0) {
    throw new UsageError(
      `--size: expected even dimensions of 2 or more, got ${sizeRaw}`,
    );
  }
  const pad = wholeNumber("--pad", padRaw, 0);
  if (pad * 2 >= Math.min(width, height)) {
    throw new UsageError(
      `--pad: ${pad} leaves no room inside ${width}x${height}`,
    );
  }
  if (!COLOR.test(bg)) {
    throw new UsageError(
      `--bg: expected a hex color (#rrggbb) or color name, got ${bg}`,
    );
  }
  return { width, height, pad, bg };
}

/**
 * Encodes 2D edit shots onto a uniform canvas and concatenates them into
 * `partial`. Each shot may have its own screen dimensions.
 *
 * @param film The validated edit shots, one per cut.
 * @param fps The film frame rate.
 * @param canvas The target canvas dimensions, padding, and backdrop color.
 * @param crf The x264 quality factor.
 * @param audio Optional audio track path.
 * @param partial The temporary output file beside the final target.
 * @param outPath The requested output path, for error messages.
 */
function encodeEdit2d(
  film: { name: string; files: string[] }[],
  fps: number,
  canvas: { width: number; height: number; pad: number; bg: string },
  crf: string,
  audio: string | undefined,
  partial: string,
  outPath: string,
) {
  const multiScreen = film.filter((shot) => shot.name.includes("/"));
  if (multiScreen.length > 0) {
    throw new ReelError(
      `--stage edit needs one screen per shot, found multi-screen shots: ${multiScreen.map((s) => s.name).join(", ")}`,
    );
  }
  const innerW = canvas.width - canvas.pad * 2;
  const innerH = canvas.height - canvas.pad * 2;
  const filter = [
    `scale=${innerW}:${innerH}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${canvas.width}:${canvas.height}:(ow-iw)/2:(oh-ih)/2:color=${canvas.bg}`,
    "setsar=1",
    "format=yuv420p",
  ].join(",");

  const scratch = mkdtempSync(join(tmpdir(), "reel-assemble-2d-"));
  try {
    const clips: string[] = [];
    for (const shot of film) {
      const extensions = new Set(
        shot.files.map((file) => extname(file).toLowerCase()),
      );
      if (extensions.size > 1) {
        throw new ReelError(
          `${shot.name}: mixed frame extensions (${[...extensions].join(", ")}) are not supported in --stage edit`,
        );
      }
      const ext = [...extensions][0]!;
      const shotSequence = join(scratch, shot.name);
      linkSequence(shotSequence, shot.files, ext);

      const clip = join(scratch, `${shot.name}.mp4`);
      const shotEncode = spawnSync(
        "ffmpeg",
        [
          ...["-loglevel", "error", "-y"],
          ...["-framerate", String(fps)],
          ...["-i", join(shotSequence, `%06d${ext}`)],
          ...["-vf", filter],
          ...["-c:v", "libx264", "-preset", "slow"],
          ...["-crf", crf],
          ...["-pix_fmt", "yuv420p", "-an"],
          clip,
        ],
        { encoding: "utf8" },
      );
      if (shotEncode.error || shotEncode.status !== 0) {
        throw new ReelError(
          `ffmpeg failed on shot ${shot.name}, ${outPath} is unchanged: ${shotEncode.error?.message ?? shotEncode.stderr.trim()}`,
        );
      }
      clips.push(clip);
    }

    const listFile = join(scratch, "concat.txt");
    writeFileSync(
      listFile,
      `${clips.map((clip) => `file '${clip.replace(/'/g, "'\\''")}'`).join("\n")}\n`,
    );
    const concat = spawnSync(
      "ffmpeg",
      [
        ...["-loglevel", "error", "-y"],
        ...["-f", "concat", "-safe", "0", "-i", listFile],
        ...(audio ? ["-i", audio] : []),
        ...["-c:v", "copy", "-movflags", "+faststart"],
        ...(audio ? ["-c:a", "aac", "-shortest"] : ["-an"]),
        partial,
      ],
      { encoding: "utf8" },
    );
    if (concat.error || concat.status !== 0) {
      rmSync(partial, { force: true });
      throw new ReelError(
        `ffmpeg failed, ${outPath} is unchanged: ${concat.error?.message ?? concat.stderr.trim()}`,
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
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
      stage: { type: "string", default: "graded" },
      size: { type: "string", default: "1280x720" },
      pad: { type: "string", default: "32" },
      bg: { type: "string", default: "#0e1118" },
      audio: { type: "string" },
      crf: { type: "string", default: "18" },
    },
  },
  (values) => {
    const outPath = required(values, "out");
    const cutsPath = required(values, "cuts");
    const stage = required(values, "stage");
    const audio = text(values, "audio");
    if (extname(outPath) !== ".mp4") {
      throw new UsageError(`--out: expected an .mp4 file, got ${outPath}`);
    }
    if (stage !== "edit" && stage !== "graded") {
      throw new UsageError(`--stage: expected edit or graded, got ${stage}`);
    }
    if (audio && !existsSync(audio)) {
      throw new UsageError(`--audio: no file at ${audio}`);
    }
    const canvas =
      stage === "edit"
        ? parseCanvas(
            required(values, "size"),
            required(values, "pad"),
            required(values, "bg"),
          )
        : undefined;

    const cuts = readCuts(cutsPath);
    const film = filmFrames(
      cuts,
      shotsDirectory(cutsPath, text(values, "shots")),
      stage,
    );
    const files = film.flatMap((shot) => shot.files);

    // The encode goes to a file beside the target and takes its place only
    // once whole: a failed run leaves the previous film as it was.
    const out = resolve(outPath);
    const partial = join(dirname(out), `.partial-${process.pid}.mp4`);
    mkdirSync(dirname(out), { recursive: true });

    if (stage === "edit") {
      encodeEdit2d(
        film,
        cuts.fps,
        canvas!,
        required(values, "crf"),
        audio,
        partial,
        outPath,
      );
    } else {
      const sequence = resolve(
        text(values, "sequence") ?? join(dirname(cutsPath), "sequence"),
      );
      linkSequence(sequence, files);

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
    }
    renameSync(partial, out);

    const seconds = (files.length / cuts.fps).toFixed(2);
    console.log(
      `${outPath}: ${film.length} shots, ${files.length} frames, ${seconds} s at ${cuts.fps} fps, ${audio ? "with sound" : "no sound"}`,
    );
  },
);
