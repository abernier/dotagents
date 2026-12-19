// reel-contact-sheet: one picture of the whole film, a row per shot holding
// its first, middle and last frame. Reading down the sheet, the last tile of
// a row and the first tile of the next are the two sides of a cut. It reads
// the graded frames, or with `--stage edit` the screen footage before any
// render, where a shot showing several screens gets a row per screen. Exit 0
// when the sheet is written, 1 when a shot is missing, short or long, or
// ffmpeg failed, 125 on bad arguments. When to look at one: "4. Storyboard
// gate" and "9. Assemble and review" in this skill's SKILL.md.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  main,
  ReelError,
  required,
  text,
  UsageError,
  wholeNumber,
} from "./reel.cli.mts";
import { filmFrames, readCuts, shotsDirectory } from "./reel.cuts.mts";

const HELP = `Usage: reel-contact-sheet --out <sheet.jpg> [options]

Tile the film into one picture: a row per shot with its first, middle and
last frame, so every cut shows both of its sides.

  --out <file>     the picture to write, a .jpg or .png (required)
  --cuts <file>    the cut list (default: cuts.json)
  --shots <dir>    the shots folder (default: shots beside the cuts)
  --stage <stage>  which frames to read: graded (default) or edit
  --step <n>       frame stride used during draft renders (default: 1)
  --tile <WxH>     the box each frame is fitted into (default: 480x270)`;

/**
 * The frames of a shot the sheet shows: first, middle, last.
 *
 * @param files The shot's frames, in order.
 */
function tilesOf(files: string[]) {
  return [files[0], files[Math.floor((files.length - 1) / 2)], files.at(-1)!];
}

await main(
  {
    name: "reel-contact-sheet",
    help: HELP,
    options: {
      out: { type: "string" },
      cuts: { type: "string", default: "cuts.json" },
      shots: { type: "string" },
      stage: { type: "string", default: "graded" },
      step: { type: "string", default: "1" },
      tile: { type: "string", default: "480x270" },
    },
  },
  (values) => {
    const outPath = required(values, "out");
    const cutsPath = required(values, "cuts");
    const stage = required(values, "stage");
    if (stage !== "edit" && stage !== "graded") {
      throw new UsageError(`--stage: expected edit or graded, got ${stage}`);
    }
    const frameStep = wholeNumber("--step", required(values, "step"), 1);
    if (stage === "edit" && frameStep > 1) {
      throw new UsageError(
        "--step above 1 is only supported with --stage graded",
      );
    }
    const box = /^(\d+)x(\d+)$/.exec(required(values, "tile"));
    if (!box) {
      throw new UsageError(
        `--tile: expected WIDTHxHEIGHT, got ${text(values, "tile")}`,
      );
    }
    const [width, height] = [box[1], box[2]];
    const film = filmFrames(
      readCuts(cutsPath),
      shotsDirectory(cutsPath, text(values, "shots")),
      stage,
      frameStep,
    );
    const tiles = film.flatMap((shot) => tilesOf(shot.files));

    // Every frame is fitted into the same box, since a phone's footage and
    // a laptop's differ in shape, then the rows are stacked.
    const fitted = tiles.map(
      (_, at) =>
        `[${at}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1[t${at}]`,
    );
    const rows = film.map(
      (_, row) =>
        `[t${row * 3}][t${row * 3 + 1}][t${row * 3 + 2}]hstack=inputs=3[r${row}]`,
    );
    const stacked =
      film.length === 1
        ? "[r0]copy[sheet]"
        : `${film.map((_, row) => `[r${row}]`).join("")}vstack=inputs=${film.length}[sheet]`;

    const out = resolve(outPath);
    mkdirSync(dirname(out), { recursive: true });
    const tile = spawnSync(
      "ffmpeg",
      [
        ...["-loglevel", "error", "-y"],
        ...tiles.flatMap((file) => ["-i", file]),
        ...["-filter_complex", [...fitted, ...rows, stacked].join(";")],
        ...["-map", "[sheet]", "-frames:v", "1", "-update", "1"],
        out,
      ],
      { encoding: "utf8" },
    );
    if (tile.error || tile.status !== 0) {
      throw new ReelError(
        `ffmpeg failed: ${tile.error?.message ?? tile.stderr.trim()}`,
      );
    }
    console.log(
      `${outPath}: ${film.length} rows (${film.map((shot) => shot.name).join(", ")}), each first, middle, last ${stage} frame`,
    );
  },
);
