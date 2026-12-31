import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { command, scratchDirectory } from "./reel.support.mts";

// Stand-in Blender supporting both reel.bundle.py (pack) and reel.render-frames.py (render).
const STAND_IN_BLENDER = `#!/bin/sh
script=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--python" ]; then script="$arg"; fi
  prev="$arg"
done
while [ "$1" != "--" ]; do shift; done
shift

case "$script" in
  *reel.bundle.py)
    stage="$1"
    meta="$2"
    mkdir -p "$stage/media"
    printf 'fake-blend' > "$stage/shot.blend"
    printf 'fake-mp4' > "$stage/media/00-screen.mp4"
    cat > "$meta" <<'JSON'
{
  "blenderVersion": "5.2.0",
  "blenderMinor": "5.2",
  "engine": "cycles",
  "samples": 32,
  "percent": 100,
  "resolution": [1920, 1080],
  "fps": 60,
  "frameStart": 1,
  "frameEnd": 10,
  "media": ["media/00-screen.mp4"]
}
JSON
    ;;
  *)
    if [ -n "\${REEL_BLENDER_VERSION:-}" ] && [ "\${STAND_IN_VERSION:-5.2}" != "$REEL_BLENDER_VERSION" ]; then
      echo "Blender version mismatch: required $REEL_BLENDER_VERSION, found \${STAND_IN_VERSION:-5.2}" >&2
      exit 1
    fi
    out="$1"
    range="$4"
    case "$range" in
      *-*)
        start=\${range%-*}
        last=\${range#*-}
        ;;
      *)
        start=1
        last=$range
        ;;
    esac
    step=\${6:-\${REEL_FRAME_STEP:-1}}
    mkdir -p "$out"
    frame=$start
    while [ "$frame" -le "$last" ]; do
      file=$(printf '%s/%04d.png' "$out" "$frame")
      if [ ! -s "$file" ]; then
        printf 'frame-%04d-%s' "$frame" "\${STAND_IN_SALT:-a}" > "$file"
      fi
      frame=$((frame + step))
    done
    ;;
esac
`;

function fixture() {
  const dir = scratchDirectory();
  const blender = join(dir, "stand-in-blender");
  writeFileSync(blender, STAND_IN_BLENDER);
  chmodSync(blender, 0o755);
  mkdirSync(join(dir, "shots", "hero"), { recursive: true });
  writeFileSync(join(dir, "shots", "hero", "shot.blend"), "source-blend");
  const bundle = command("reel-bundle", dir);
  return { dir, blender, bundle };
}

test("pack -> render two chunks -> merge produces complete verified graded shot", () => {
  const { dir, blender, bundle } = fixture();
  const packed = bundle([
    "pack",
    "--blend",
    "shots/hero/shot.blend",
    "--out",
    "hero-bundle.tar.gz",
    "--chunk",
    "5",
    "--blender",
    blender,
    "--json",
  ]);
  assert.equal(packed.status, 0, packed.stdout + packed.stderr);
  const packInfo = JSON.parse(packed.stdout);
  assert.equal(packInfo.bundle.frames, 10);
  assert.equal(packInfo.bundle.blenderMinor, "5.2");
  assert.deepEqual(packInfo.bundle.media, ["media/00-screen.mp4"]);
  assert.deepEqual(packInfo.bundle.chunks, [
    { index: 1, start: 1, end: 5, frames: 5 },
    { index: 2, start: 6, end: 10, frames: 5 },
  ]);

  const workCache = join(dir, "worker-cache");
  const c1 = bundle([
    "render",
    "--bundle",
    "hero-bundle.tar.gz",
    "--start",
    "1",
    "--end",
    "5",
    "--out",
    "chunk-1.tar",
    "--work",
    workCache,
    "--blender",
    blender,
    "--json",
  ]);
  assert.equal(c1.status, 0, c1.stdout + c1.stderr);
  const c1Info = JSON.parse(c1.stdout);
  assert.equal(c1Info.frames, 5);
  assert.equal(c1Info.bundleSha256, packInfo.sha256);

  // Second chunk reuses the sha256 cache directory.
  const c2 = bundle([
    "render",
    "--bundle",
    "hero-bundle.tar.gz",
    "--start",
    "6",
    "--end",
    "10",
    "--out",
    "chunk-2.tar.gz",
    "--work",
    workCache,
    "--blender",
    blender,
    "--json",
  ]);
  assert.equal(c2.status, 0, c2.stdout + c2.stderr);
  assert.ok(existsSync(join(workCache, packInfo.sha256, ".ready")));

  const merged = bundle([
    "merge",
    "--shot",
    "shots/merged",
    "--frames",
    "10",
    "chunk-1.tar",
    "chunk-2.tar.gz",
  ]);
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.match(merged.stdout, /^merged MERGED: 10\/10 graded frames/m);
  assert.deepEqual(readdirSync(join(dir, "shots", "merged", "graded")).sort(), [
    "0001.png",
    "0002.png",
    "0003.png",
    "0004.png",
    "0005.png",
    "0006.png",
    "0007.png",
    "0008.png",
    "0009.png",
    "0010.png",
  ]);
});

test("render enforces Blender minor version match unless --allow-version-mismatch is set", () => {
  const { dir, blender, bundle } = fixture();
  assert.equal(
    bundle([
      "pack",
      "--blend",
      "shots/hero/shot.blend",
      "--out",
      "hero.tar",
      "--blender",
      blender,
    ]).status,
    0,
  );

  const mismatch = bundle(
    [
      "render",
      "--bundle",
      "hero.tar",
      "--start",
      "1",
      "--end",
      "2",
      "--out",
      "c1.tar",
      "--retries",
      "1",
      "--work",
      join(dir, "cache"),
      "--blender",
      blender,
    ],
    { STAND_IN_VERSION: "4.5" },
  );
  assert.equal(mismatch.status, 1);

  const allowed = bundle(
    [
      "render",
      "--bundle",
      "hero.tar",
      "--start",
      "1",
      "--end",
      "2",
      "--out",
      "c1.tar",
      "--allow-version-mismatch",
      "--work",
      join(dir, "cache"),
      "--blender",
      blender,
    ],
    { STAND_IN_VERSION: "4.5" },
  );
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
});

test("merge reports missing frame ranges, checksum tampering, and conflicting duplicates", () => {
  const { dir, blender, bundle } = fixture();
  assert.equal(
    bundle([
      "pack",
      "--blend",
      "shots/hero/shot.blend",
      "--out",
      "hero.tar",
      "--blender",
      blender,
    ]).status,
    0,
  );
  assert.equal(
    bundle([
      "render",
      "--bundle",
      "hero.tar",
      "--start",
      "1",
      "--end",
      "4",
      "--out-dir",
      "chunk-dir-1",
      "--work",
      join(dir, "cache"),
      "--blender",
      blender,
    ]).status,
    0,
  );

  // Incomplete merge lists missing range 5-10.
  const incomplete = bundle([
    "merge",
    "--shot",
    "shots/out",
    "--frames",
    "10",
    "chunk-dir-1",
  ]);
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stdout, /missing: 5-10/);

  // Re-merging identical chunk is idempotent.
  const conflictChunk = join(dir, "chunk-conflict");
  mkdirSync(conflictChunk, { recursive: true });
  writeFileSync(join(conflictChunk, "0001.png"), "different-bytes");
  const conflict = bundle([
    "merge",
    "--shot",
    "shots/out",
    "--frames",
    "10",
    "chunk-conflict",
  ]);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /conflicts with an existing frame/);

  // Tampered checksum in chunk.json is rejected.
  const tampered = join(dir, "chunk-dir-1");
  writeFileSync(join(tampered, "0002.png"), "corrupted-frame");
  const badHash = bundle([
    "merge",
    "--shot",
    "shots/out2",
    "--frames",
    "4",
    "chunk-dir-1",
  ]);
  assert.equal(badHash.status, 1);
  assert.match(badHash.stderr, /checksum mismatch for 0002\.png/);
});

test("merge rejects archives containing symlinks", () => {
  const { dir, bundle } = fixture();
  const stage = join(dir, "evil");
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(dir, "secret.txt"), "nope");
  symlinkSync(join(dir, "secret.txt"), join(stage, "0001.png"));
  const tar = spawnSync("tar", [
    "-cf",
    join(dir, "evil.tar"),
    "-C",
    stage,
    "0001.png",
  ]);
  assert.equal(tar.status, 0);

  const result = bundle([
    "merge",
    "--shot",
    "shots/safe",
    "--frames",
    "1",
    "evil.tar",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsafe archive entry type/);
  assert.equal(
    existsSync(join(dir, "shots", "safe", "graded", "0001.png")),
    false,
  );
});

test("usage errors exit 125", () => {
  const { bundle } = fixture();
  assert.equal(bundle(["unknown"]).status, 125);
  assert.equal(
    bundle(["merge", "--shot", "shots/x", "--frames", "5"]).status,
    125,
  );
  assert.equal(
    bundle([
      "render",
      "--bundle",
      "missing.tar",
      "--start",
      "5",
      "--end",
      "2",
      "--out",
      "out.tar",
    ]).status,
    125,
  );
  // Read-only sanity check that bundle.ts exists.
  assert.ok(
    readFileSync(
      join(process.cwd(), "shared/skills/device-reel/reel.bundle.mts"),
      "utf8",
    ).length > 0,
  );
});
