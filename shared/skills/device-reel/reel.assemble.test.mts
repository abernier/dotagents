import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  command,
  noFfmpeg,
  scratchDirectory,
  writeCuts,
  writeFrames,
} from "./reel.support.mts";

/**
 * A scratch film of two graded shots, with both commands ready to run in it.
 */
function film() {
  const directory = scratchDirectory();
  writeCuts(directory, [
    ["wide", 3],
    ["detail", 4],
  ]);
  writeFrames(directory, "wide", "graded", 3);
  writeFrames(directory, "detail", "graded", 4);
  return {
    directory,
    assemble: command("reel-assemble", directory),
    contactSheet: command("reel-contact-sheet", directory),
  };
}

/**
 * Reads a media file's first video stream, and how many audio streams it has.
 *
 * @param path The file.
 */
function probe(path: string) {
  const result = spawnSync(
    "ffprobe",
    ["-v", "error", "-count_frames", "-show_streams", "-of", "json", path],
    { encoding: "utf8" },
  );
  const streams: { codec_type: string; [key: string]: unknown }[] = JSON.parse(
    result.stdout,
  ).streams;
  return {
    video: streams.find((stream) => stream.codec_type === "video")!,
    audio: streams.filter((stream) => stream.codec_type === "audio").length,
  };
}

test(
  "the film holds every shot's frames, in the cut list's order, and no sound",
  { skip: noFfmpeg },
  () => {
    const { directory, assemble } = film();
    const result = assemble(["--out", "film.mp4"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /2 shots, 7 frames, 0\.12 s at 60 fps, no sound/,
    );

    const { video, audio } = probe(join(directory, "film.mp4"));
    assert.equal(video.nb_read_frames, "7");
    assert.equal(audio, 0);
    assert.equal(
      readlinkSync(join(directory, "sequence", "000001.png")),
      join(directory, "shots", "wide", "graded", "0001.png"),
    );
    assert.equal(
      readlinkSync(join(directory, "sequence", "000004.png")),
      join(directory, "shots", "detail", "graded", "0001.png"),
    );
  },
);

test(
  "a shot cut shorter leaves no frame of the longer film in the sequence",
  { skip: noFfmpeg },
  () => {
    const { directory, assemble } = film();
    assert.equal(assemble(["--out", "film.mp4"]).status, 0);
    rmSync(join(directory, "shots", "detail", "graded", "0004.png"));
    writeCuts(directory, [
      ["wide", 3],
      ["detail", 3],
    ]);
    const result = assemble(["--out", "film.mp4"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      lstatSync(join(directory, "sequence", "000007.png"), {
        throwIfNoEntry: false,
      }),
      undefined,
    );
    assert.equal(probe(join(directory, "film.mp4")).video.nb_read_frames, "6");
  },
);

test(
  "a renamed shot replaces dangling sequence links instead of failing with EEXIST",
  { skip: noFfmpeg },
  () => {
    const { directory, assemble } = film();
    assert.equal(assemble(["--out", "film.mp4"]).status, 0);
    rmSync(join(directory, "shots", "detail"), {
      recursive: true,
      force: true,
    });
    writeFrames(directory, "closeup", "graded", 4);
    writeCuts(directory, [
      ["wide", 3],
      ["closeup", 4],
    ]);
    const result = assemble(["--out", "film.mp4"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readlinkSync(join(directory, "sequence", "000004.png")),
      join(directory, "shots", "closeup", "graded", "0001.png"),
    );
    assert.equal(probe(join(directory, "film.mp4")).video.nb_read_frames, "7");
  },
);

test("a short shot is refused and nothing is encoded: exit 1", () => {
  const { directory, assemble } = film();
  rmSync(join(directory, "shots", "detail", "graded", "0004.png"));
  const result = assemble(["--out", "film.mp4"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /detail: 3 of 4 graded frames/);
  assert.equal(existsSync(join(directory, "film.mp4")), false);
});

test("a frame whose writer died, an empty file, does not count", () => {
  const { directory, assemble } = film();
  writeFileSync(join(directory, "shots", "wide", "graded", "0003.png"), "");
  const result = assemble(["--out", "film.mp4"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /wide: 2 of 3 graded frames/);
});

test("a shot with more frames than its cut is refused too", () => {
  const { directory, assemble } = film();
  writeFrames(directory, "wide", "graded", 5);
  const result = assemble(["--out", "film.mp4"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /wide: 5 of 3 graded frames/);
});

test("every unready shot is named in one run, a missing one included", () => {
  const { directory, assemble } = film();
  writeCuts(directory, [
    ["wide", 3],
    ["detail", 9],
    ["result", 2],
  ]);
  const result = assemble(["--out", "film.mp4"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /detail: 4 of 9 graded frames/);
  assert.match(result.stderr, /result: 0 of 2 graded frames/);
});

test("a shot listed twice in the cut list is a usage error: exit 125", () => {
  const { directory, assemble } = film();
  writeCuts(directory, [
    ["wide", 3],
    ["wide", 3],
  ]);
  const result = assemble(["--out", "film.mp4"]);
  assert.equal(result.status, 125);
  assert.match(result.stderr, /repeated: wide/);
});

test(
  "the contact sheet has a row per shot and three tiles per row",
  { skip: noFfmpeg },
  () => {
    const { directory, contactSheet } = film();
    const result = contactSheet(["--out", "sheet.png", "--tile", "40x30"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2 rows \(wide, detail\)/);
    const { video } = probe(join(directory, "sheet.png"));
    assert.deepEqual([video.width, video.height], [120, 60]);
  },
);

test(
  "the sheet of the screen footage takes shots of different shapes",
  { skip: noFfmpeg },
  () => {
    const { directory, contactSheet } = film();
    writeFrames(directory, "wide", "edit", 3, [32, 20]);
    writeFrames(directory, "detail", "edit", 4, [12, 26]);
    const result = contactSheet([
      "--out",
      "storyboard.jpg",
      "--stage",
      "edit",
      "--tile",
      "40x30",
    ]);
    assert.equal(result.status, 0, result.stderr);
    const { video } = probe(join(directory, "storyboard.jpg"));
    assert.deepEqual([video.width, video.height], [120, 60]);
  },
);

test("the contact sheet refuses a short shot as the assembly does", () => {
  const { directory, contactSheet } = film();
  rmSync(join(directory, "shots", "wide", "graded", "0001.png"));
  const result = contactSheet(["--out", "sheet.jpg"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /wide: 2 of 3 graded frames/);
  assert.equal(existsSync(join(directory, "sheet.jpg")), false);
});

test(
  "a shot showing several screens gets a row of footage per screen",
  { skip: noFfmpeg },
  () => {
    const { directory, contactSheet } = film();
    writeFrames(directory, "wide", "edit", 3);
    writeFrames(directory, "detail", "edit/laptop", 4, [32, 20]);
    writeFrames(directory, "detail", "edit/phone", 4, [12, 26]);
    const result = contactSheet([
      ...["--out", "storyboard.jpg", "--stage", "edit", "--tile", "40x30"],
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /3 rows \(wide, detail\/laptop, detail\/phone\)/,
    );
    const { video } = probe(join(directory, "storyboard.jpg"));
    assert.deepEqual([video.width, video.height], [120, 90]);
  },
);

test("a screen whose footage is short is named with its shot", () => {
  const { directory, contactSheet } = film();
  writeFrames(directory, "wide", "edit", 3);
  writeFrames(directory, "detail", "edit/laptop", 4);
  writeFrames(directory, "detail", "edit/phone", 2);
  const result = contactSheet(["--out", "storyboard.jpg", "--stage", "edit"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /detail\/phone: 2 of 4 edit frames/);
});

test(
  "2D edit assembly frames shots of different shapes onto one canvas",
  { skip: noFfmpeg },
  () => {
    const { directory, assemble } = film();
    writeFrames(directory, "wide", "edit", 3, [32, 20]);
    writeFrames(directory, "detail", "edit", 4, [12, 26]);
    const result = assemble([
      "--out",
      "film-2d.mp4",
      "--stage",
      "edit",
      "--size",
      "320x180",
      "--pad",
      "16",
      "--bg",
      "#0e1118",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /2 shots, 7 frames, 0\.12 s at 60 fps, no sound/,
    );
    const { video, audio } = probe(join(directory, "film-2d.mp4"));
    assert.equal(video.nb_read_frames, "7");
    assert.deepEqual([video.width, video.height], [320, 180]);
    assert.equal(video.sample_aspect_ratio, "1:1");
    assert.equal(video.pix_fmt, "yuv420p");
    assert.equal(audio, 0);
  },
);

test(
  "custom fps in cuts.json overrides the 60 fps default",
  { skip: noFfmpeg },
  () => {
    const { directory, assemble } = film();
    writeCuts(
      directory,
      [
        ["wide", 3],
        ["detail", 4],
      ],
      30,
    );
    const result = assemble(["--out", "film-30.mp4"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /2 shots, 7 frames, 0\.23 s at 30 fps, no sound/,
    );
    const { video } = probe(join(directory, "film-30.mp4"));
    assert.equal(video.r_frame_rate, "30/1");
  },
);

test("2D edit assembly refuses a short shot and encodes nothing: exit 1", () => {
  const { directory, assemble } = film();
  writeFrames(directory, "wide", "edit", 3);
  writeFrames(directory, "detail", "edit", 2);
  const result = assemble(["--out", "film-2d.mp4", "--stage", "edit"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /detail: 2 of 4 edit frames/);
  assert.equal(existsSync(join(directory, "film-2d.mp4")), false);
});

test("2D edit assembly refuses multi-screen shots: exit 1", () => {
  const { directory, assemble } = film();
  writeFrames(directory, "wide", "edit", 3);
  writeFrames(directory, "detail", "edit/laptop", 4);
  writeFrames(directory, "detail", "edit/phone", 4);
  const result = assemble(["--out", "film-2d.mp4", "--stage", "edit"]);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /multi-screen shots: detail\/laptop, detail\/phone/,
  );
  assert.equal(existsSync(join(directory, "film-2d.mp4")), false);
});

test("2D edit assembly rejects invalid stage, odd size, oversized pad, or bad bg: exit 125", () => {
  const { assemble } = film();
  assert.equal(assemble(["--out", "film.mp4", "--stage", "raw"]).status, 125);
  assert.equal(
    assemble(["--out", "film.mp4", "--stage", "edit", "--size", "1281x720"])
      .status,
    125,
  );
  assert.equal(
    assemble([
      "--out",
      "film.mp4",
      "--stage",
      "edit",
      "--size",
      "100x100",
      "--pad",
      "50",
    ]).status,
    125,
  );
  assert.equal(
    assemble(["--out", "film.mp4", "--stage", "edit", "--bg", "#000,scale=1:1"])
      .status,
    125,
  );
});
