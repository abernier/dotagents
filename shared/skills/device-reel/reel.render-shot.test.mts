import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  command,
  scratchDirectory,
  writeCuts,
  writeFrames,
} from "./reel.support.mts";

// The stand-in for Blender: it writes the frames it is asked for and skips
// those already there, as a resuming render does. STAND_IN_DIES_AFTER makes
// it kill itself once it has written that many frames in one run, the way
// macOS kills a Blender short of memory; STAND_IN_STOPS_AT makes it end
// normally without ever writing a frame past that one.
const STAND_IN_BLENDER = `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
shift
out=$1
last=\${4#1-}
step=\${6:-\${REEL_FRAME_STEP:-1}}
echo "stand-in engine $REEL_ENGINE samples $REEL_SAMPLES step $REEL_FRAME_STEP args $*"
mkdir -p "$out"
written=0
frame=1
while [ "$frame" -le "$last" ] && [ "$frame" -le "\${STAND_IN_STOPS_AT:-$last}" ]; do
  file=$(printf '%s/%04d.%s' "$out" "$frame" "\${STAND_IN_EXT:-png}")
  if [ ! -s "$file" ]; then
    if [ "$written" -ge "\${STAND_IN_DIES_AFTER:-$last}" ]; then kill -9 $$; fi
    echo frame > "$file"
    written=$((written + 1))
  fi
  frame=$((frame + step))
done
`;

// The stand-in for a grade script: one graded frame per raw frame, and a
// mark that it ran at all.
const STAND_IN_GRADE = `raw=$1
graded=$2
touch "$graded/../grade-ran"
for file in "$raw"/*.exr; do
  name=$(basename "$file" .exr)
  [ "$name" = "\${STAND_IN_GRADE_SKIPS:-none}" ] || echo graded > "$graded/$name.png"
done
`;

/**
 * A scratch film with the stand-ins in it and reel-render-shot ready to run
 * on its one shot.
 */
function film() {
  const directory = scratchDirectory();
  const blender = join(directory, "stand-in-blender");
  writeFileSync(blender, STAND_IN_BLENDER);
  chmodSync(blender, 0o755);
  writeFileSync(join(directory, "grade.sh"), STAND_IN_GRADE);
  writeFileSync(join(directory, "render.py"), "");
  writeFileSync(join(directory, "shot.blend"), "");
  const shot = join(directory, "shots", "wide");
  mkdirSync(shot, { recursive: true });
  const renderShot = command("reel-render-shot", directory);
  return {
    directory,
    shot,
    /**
     * Renders the shot, ten frames long unless the arguments say otherwise.
     *
     * @param args Further arguments, which win over the defaults.
     * @param env The stand-ins' switches.
     */
    render: (args: string[] = [], env: NodeJS.ProcessEnv = {}) =>
      renderShot(
        [
          ...["--shot", "shots/wide", "--blend", "shot.blend"],
          ...["--frames", "10", "--engine", "eevee", "--samples", "16"],
          ...["--blender", blender],
          ...args,
        ],
        env,
      ),
    frames: (stage: string) => readdirSync(join(shot, stage)).sort(),
  };
}

const ownScripts = ["--script", "render.py", "--grade", "grade.sh"];

test("a render that runs through is done in one try: exit 0", () => {
  const { render, frames, shot } = film();
  const result = render();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^wide render try 1 exit 0 frames 10\/10$/m);
  assert.match(result.stdout, /^wide DONE: 10 graded frames/m);
  assert.equal(frames("graded").length, 10);
  // Engine, samples and resolution reach the Blender side.
  assert.match(
    readFileSync(join(shot, "render.log"), "utf8"),
    /engine eevee samples 16 step 1 args .*\/graded 100 16 10 eevee$/m,
  );
});

test("a render killed midway is started again and resumes: exit 0", () => {
  const { render, frames } = film();
  const result = render([], { STAND_IN_DIES_AFTER: "4" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // Four frames a run: 4, 8, then the last two.
  assert.match(result.stdout, /^wide render try 1 exit .* frames 4\/10$/m);
  assert.match(result.stdout, /^wide render try 2 exit .* frames 8\/10$/m);
  assert.match(result.stdout, /^wide render try 3 exit 0 frames 10\/10$/m);
  assert.equal(frames("graded").length, 10);
});

test("a render that keeps dying fails once the tries run out: exit 1", () => {
  const { render, frames } = film();
  const result = render(["--retries", "3"], { STAND_IN_DIES_AFTER: "2" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^wide render try 3 exit .* frames 6\/10$/m);
  assert.doesNotMatch(result.stdout, /try 4/);
  assert.match(
    result.stdout,
    /^wide FAILED: graded incomplete, 6 of 10 frames/m,
  );
  assert.equal(frames("graded").length, 6);
});

test("a render that ends normally but short still fails: exit 1", () => {
  const { render } = film();
  const result = render(["--retries", "2"], { STAND_IN_STOPS_AT: "7" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^wide render try 2 exit 0 frames 7\/10$/m);
  assert.match(result.stdout, /^wide FAILED/m);
});

test("a truncated shot is refused by the assembly: no film is encoded", () => {
  const { directory, render } = film();
  writeCuts(directory, [["wide", 10]]);
  assert.equal(
    render(["--retries", "1"], { STAND_IN_STOPS_AT: "7" }).status,
    1,
  );
  const result = command("reel-assemble", directory)(["--out", "film.mp4"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /wide: 7 of 10 graded frames/);
  assert.equal(existsSync(join(directory, "film.mp4")), false);
});

test("a shot holding more frames than its cut fails without rendering", () => {
  const { directory, render, shot } = film();
  writeFrames(directory, "wide", "graded", 12);
  const result = render();
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /^wide FAILED: graded incomplete, 12 of 10 frames/m,
  );
  assert.equal(existsSync(join(shot, "render.log")), false);
});

test("--fresh empties the shot before rendering it again", () => {
  const { directory, render, frames } = film();
  writeFrames(directory, "wide", "graded", 12);
  const result = render(["--fresh"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(frames("graded").length, 10);
});

test("with scripts of the film's own, raw frames are rendered then graded", () => {
  const { render, frames, shot } = film();
  const result = render(ownScripts, {
    STAND_IN_EXT: "exr",
    STAND_IN_DIES_AFTER: "6",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^wide render try 2 exit 0 frames 10\/10$/m);
  assert.match(result.stdout, /^wide grade try 1 exit 0 frames 10\/10$/m);
  assert.equal(frames("raw").length, 10);
  assert.equal(frames("graded").length, 10);
  assert.match(
    readFileSync(join(shot, "render.log"), "utf8"),
    /args .*\/raw 100 16 1-10$/m,
  );
});

test("an incomplete render is never graded: exit 1", () => {
  const { render, shot } = film();
  const result = render([...ownScripts, "--retries", "2"], {
    STAND_IN_EXT: "exr",
    STAND_IN_STOPS_AT: "9",
  });
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /^wide FAILED: render incomplete, 9 of 10 frames/m,
  );
  assert.equal(existsSync(join(shot, "grade-ran")), false);
});

test("an incomplete grade fails the shot: exit 1", () => {
  const { render } = film();
  const result = render([...ownScripts, "--retries", "2"], {
    STAND_IN_EXT: "exr",
    STAND_IN_GRADE_SKIPS: "0005",
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^wide grade try 2 exit 0 frames 9\/10$/m);
  assert.match(
    result.stdout,
    /^wide FAILED: graded incomplete, 9 of 10 frames/m,
  );
});

test("a render script without a grade script is a usage error: exit 125", () => {
  const { render } = film();
  const result = render(["--script", "render.py"]);
  assert.equal(result.status, 125);
  assert.match(result.stderr, /--script and --grade go together/);
});

test("an engine outside the allowed values is a usage error: exit 125", () => {
  const { render } = film();
  assert.equal(render(["--engine", "workbench"]).status, 125);
});

test("without PINE_BOARD_TASK or OSC on a pipe, no progress markers are emitted", () => {
  const { render } = film();
  const result = render([], { PINE_BOARD_TASK: "", REEL_PROGRESS_OSC: "" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /PINE_PROGRESS/);
  assert.doesNotMatch(result.stdout, /\x1b\]9;4;/);
});

test("with PINE_BOARD_TASK set, structured PINE_PROGRESS frame updates stream across retries", () => {
  const { render } = film();
  const result = render([], {
    STAND_IN_DIES_AFTER: "4",
    PINE_BOARD_TASK: "42",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const updates = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("PINE_PROGRESS "))
    .map((line) => JSON.parse(line.slice("PINE_PROGRESS ".length)));
  assert.deepEqual(
    updates.map((u) => u.current),
    [0, 4, 8, 10],
  );
  for (const u of updates) {
    assert.equal(u.total, 10);
    assert.equal(u.unit, "frames");
    assert.equal(u.label, "wide render");
  }
  assert.equal(updates.at(-1).etaSec, undefined);
});

test("with REEL_PROGRESS_OSC=1, standard terminal OSC 9;4 sequences are emitted and cleared", () => {
  const { render } = film();
  const result = render([], {
    STAND_IN_DIES_AFTER: "5",
    PINE_BOARD_TASK: "",
    REEL_PROGRESS_OSC: "1",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\x1b\]9;4;1;0\x07/);
  assert.match(result.stdout, /\x1b\]9;4;1;50\x07/);
  assert.match(result.stdout, /\x1b\]9;4;1;100\x07/);
  assert.match(result.stdout, /\x1b\]9;4;0\x07/);
});

test("--step renders every nth frame, reports strided total, and resumes cleanly: exit 0", () => {
  const { render, frames, shot } = film();
  const result = render(["--frames", "11", "--step", "2", "--percent", "33"], {
    STAND_IN_DIES_AFTER: "3",
    PINE_BOARD_TASK: "7",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^wide render try 1 exit .* frames 3\/6$/m);
  assert.match(result.stdout, /^wide render try 2 exit 0 frames 6\/6$/m);
  assert.match(
    result.stdout,
    /^wide DONE: 6 graded frames \(1\.\.11 step 2\)/m,
  );
  assert.deepEqual(frames("graded"), [
    "0001.png",
    "0003.png",
    "0005.png",
    "0007.png",
    "0009.png",
    "0011.png",
  ]);
  assert.match(
    readFileSync(join(shot, "render.log"), "utf8"),
    /engine eevee samples 16 step 2 args .*\/graded 33 16 11 eevee 2$/m,
  );
  const updates = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("PINE_PROGRESS "))
    .map((line) => JSON.parse(line.slice("PINE_PROGRESS ".length)));
  assert.equal(updates.at(-1).total, 6);
  assert.equal(updates.at(-1).current, 6);
});

test("--step below 1 is a usage error: exit 125", () => {
  const { render } = film();
  assert.equal(render(["--step", "0"]).status, 125);
});
