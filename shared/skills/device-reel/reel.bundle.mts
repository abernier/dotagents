// reel-bundle: pack a Blender shot into a self-contained render-farm archive,
// render any frame range of that bundle on a worker (with sha256 caching and
// version checking), and merge verified frame chunks back into a shot folder
// ready for reel-assemble.
//
// Subcommands:
//   reel-bundle pack   --blend <file> --out <archive.tar[.gz]> [options]
//   reel-bundle render --bundle <archive> --start <n> --end <n> (--out <chunk> | --out-dir <dir>) [options]
//   reel-bundle merge  --shot <dir> --frames <n> [--step <n>] <chunk...>
//
// Exit 0 on success, 1 on incomplete/corrupt render or merge, 125 on bad arguments.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isObject,
  main,
  readJson,
  ReelError,
  required,
  text,
  UsageError,
  wholeNumber,
} from "./reel.cli.mts";
import { framesIn, STAGE_EXTENSIONS } from "./reel.cuts.mts";
import { blenderPath } from "./reel.tools.mts";

const HELP = `Usage:
  reel-bundle pack   --blend <file> --out <archive.tar[.gz]> [options]
  reel-bundle render --bundle <archive> --start <n> --end <n> (--out <chunk> | --out-dir <dir>) [options]
  reel-bundle merge  --shot <dir> --frames <n> [--step <n>] <chunk...>

Pack a Blender shot (+ external movies/sequences) into a portable archive,
render a frame slice on any worker with Blender installed, and merge verified
chunks back into <shot>/graded/ for reel-assemble.

pack options:
  --blend <file>            source Blender file (required)
  --out <file>              output .tar or .tar.gz bundle (required)
  --frames <n>              shot length in frames (default: scene's frame_end)
  --engine <eevee|cycles>   default render engine recorded in bundle.json
  --samples <n>             default render samples recorded in bundle.json
  --percent <n>             default resolution percentage (default: scene's)
  --step <n>                default frame step (default: 1)
  --chunk <n>               optional chunk size to include a chunk plan in bundle.json
  --shot-name <name>        optional shot label recorded in bundle.json
  --blender <path>          Blender executable (default: $BLENDER, then PATH's)
  --json                    print machine-readable JSON summary

render options:
  --bundle <file>           bundle .tar or .tar.gz created by reel-bundle pack (required)
  --start <n>               first frame to render (required)
  --end <n>                 last frame to render (required)
  --out <file>              output chunk .tar or .tar.gz (required unless --out-dir is given)
  --out-dir <dir>           write rendered PNGs + chunk.json directly to a folder
  --frames <n>              override total frame count from bundle.json
  --engine <eevee|cycles>   override engine from bundle.json
  --samples <n>             override samples from bundle.json
  --percent <n>             override resolution percentage from bundle.json
  --step <n>                override frame step from bundle.json
  --retries <n>             render retries passed to reel-render-shot (default: 6)
  --fresh                   re-render frames in this range from scratch
  --work <dir>              cache/work directory (default: <tmpdir>/reel-bundle-cache)
  --allow-version-mismatch  skip Blender major.minor match against bundle.json
  --blender <path>          Blender executable (default: $BLENDER, then PATH's)
  --json                    print machine-readable JSON summary (progress goes to stderr)

merge options:
  --shot <dir>              destination shot folder, writes into <shot>/graded/ (required)
  --frames <n>              expected shot length in frames (required)
  --step <n>                expected frame step (default: 1)
  --overwrite               allow overwriting a frame when checksums differ
  --json                    print machine-readable JSON summary`;

const skill = dirname(fileURLToPath(import.meta.url));

export interface BundleChunk {
  index: number;
  start: number;
  end: number;
  frames: number;
}

export interface BundleManifest {
  schema: 1;
  shotName: string;
  blenderVersion: string;
  blenderMinor: string;
  engine: "eevee" | "cycles";
  samples: number;
  percent: number;
  step: number;
  frames: number;
  frameStart: number;
  frameEnd: number;
  resolution: [number, number];
  fps: number;
  blend: string;
  media: string[];
  chunks?: BundleChunk[];
}

export interface ChunkFileEntry {
  name: string;
  bytes: number;
  sha256: string;
}

export interface ChunkManifest {
  schema: 1;
  bundleSha256: string;
  shotName: string;
  start: number;
  end: number;
  step: number;
  frames: number;
  files: ChunkFileEntry[];
}

function sha256File(filePath: string) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function isGzipArchive(archivePath: string) {
  const lower = archivePath.toLowerCase();
  return lower.endsWith(".gz") || lower.endsWith(".tgz");
}

function parseFrameNumber(fileName: string) {
  const match = /^(\d+)\.png$/i.exec(basename(fileName));
  return match ? Number.parseInt(match[1], 10) : undefined;
}

function expectedFrameNumbers(start: number, end: number, step: number) {
  const numbers: number[] = [];
  for (let frame = start; frame <= end; frame += step) numbers.push(frame);
  return numbers;
}

function formatMissingRanges(missing: number[]) {
  if (missing.length === 0) return "";
  const sorted = [...missing].sort((a, b) => a - b);
  const ranges: string[] = [];
  let runStart = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(runStart === prev ? String(runStart) : `${runStart}-${prev}`);
      runStart = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(runStart === prev ? String(runStart) : `${runStart}-${prev}`);
  return ranges.join(", ");
}

function planChunks(
  frames: number,
  chunkSize: number,
  step: number,
): BundleChunk[] {
  const chunks: BundleChunk[] = [];
  let index = 1;
  for (let start = 1; start <= frames; start += chunkSize) {
    const end = Math.min(frames, start + chunkSize - 1);
    const count = expectedFrameNumbers(start, end, step).length;
    if (count === 0) continue;
    chunks.push({ index, start, end, frames: count });
    index++;
  }
  return chunks;
}

function runTar(args: string[], label: string) {
  const result = spawnSync("tar", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    throw new ReelError(`${label}: tar failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new ReelError(
      `${label}: tar exited ${result.status}: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout;
}

function assertSafeArchive(archivePath: string) {
  const names = runTar(["-tf", archivePath], `inspect ${archivePath}`)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const entry of names) {
    const normalized = entry.replace(/^\.\//, "");
    if (
      normalized.startsWith("/") ||
      normalized.split("/").includes("..") ||
      normalized.includes("\\")
    ) {
      throw new ReelError(`unsafe archive entry in ${archivePath}: ${entry}`);
    }
  }
  const verbose = runTar(["-tvf", archivePath], `verify ${archivePath}`)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of verbose) {
    const kind = line[0];
    if (kind !== "-" && kind !== "d") {
      throw new ReelError(
        `unsafe archive entry type (${kind}) in ${archivePath}: ${line}`,
      );
    }
  }
}

function createArchive(stageDir: string, archivePath: string) {
  const target = resolve(archivePath);
  mkdirSync(dirname(target), { recursive: true });
  const entries = readdirSync(stageDir).sort();
  if (entries.length === 0) {
    throw new ReelError(`cannot archive empty directory ${stageDir}`);
  }
  const flag = isGzipArchive(target) ? "-czf" : "-cf";
  runTar([flag, target, "-C", stageDir, ...entries], `create ${target}`);
  return target;
}

function extractArchiveSafely(archivePath: string, destination: string) {
  assertSafeArchive(archivePath);
  mkdirSync(destination, { recursive: true });
  runTar(["-xf", archivePath, "-C", destination], `extract ${archivePath}`);
}

function readBundleManifest(bundleDir: string): BundleManifest {
  const manifestPath = join(bundleDir, "bundle.json");
  const raw = readJson(manifestPath);
  if (!isObject(raw) || raw.schema !== 1 || typeof raw.blend !== "string") {
    throw new ReelError(`invalid bundle manifest at ${manifestPath}`);
  }
  return raw as unknown as BundleManifest;
}

function ensureExtractedBundle(bundlePath: string, workBase: string) {
  const absBundle = resolve(bundlePath);
  if (!existsSync(absBundle)) {
    throw new UsageError(`no bundle at ${bundlePath}`);
  }
  const bundleSha256 = sha256File(absBundle);
  const cacheDir = join(resolve(workBase), bundleSha256);
  const readyMarker = join(cacheDir, ".ready");
  if (!existsSync(readyMarker)) {
    mkdirSync(resolve(workBase), { recursive: true });
    const staging = mkdtempSync(
      join(resolve(workBase), `.unpack-${bundleSha256.slice(0, 8)}-`),
    );
    try {
      extractArchiveSafely(absBundle, staging);
      readBundleManifest(staging);
      writeFileSync(join(staging, ".ready"), `${bundleSha256}\n`);
      if (!existsSync(cacheDir)) {
        renameSync(staging, cacheDir);
      } else {
        rmSync(staging, { recursive: true, force: true });
      }
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }
  const manifest = readBundleManifest(cacheDir);
  return { bundleSha256, cacheDir, manifest };
}

function handlePack(values: Record<string, string | boolean | undefined>) {
  const blend = resolve(required(values, "blend"));
  if (!existsSync(blend)) throw new UsageError(`no file at ${blend}`);
  const out = resolve(required(values, "out"));
  const blender = blenderPath(text(values, "blender"));
  if (!blender) {
    throw new UsageError(
      "no Blender found: pass --blender, set BLENDER, or put blender on PATH",
    );
  }
  const rawEngine = text(values, "engine");
  if (
    rawEngine !== undefined &&
    rawEngine !== "eevee" &&
    rawEngine !== "cycles"
  ) {
    throw new UsageError(
      `--engine: expected eevee or cycles, got ${rawEngine}`,
    );
  }
  const rawFrames = text(values, "frames");
  const rawSamples = text(values, "samples");
  const rawPercent = text(values, "percent");
  const step = wholeNumber("--step", text(values, "step") ?? "1", 1);
  const rawChunk = text(values, "chunk");
  const chunkSize = rawChunk ? wholeNumber("--chunk", rawChunk, 1) : undefined;
  const jsonOutput = Boolean(values.json);

  const stageDir = mkdtempSync(join(tmpdir(), "reel-bundle-pack-"));
  const metaPath = join(stageDir, ".meta.json");
  try {
    const result = spawnSync(
      blender,
      [
        "-b",
        blend,
        "--python",
        join(skill, "reel.bundle.py"),
        "--",
        stageDir,
        metaPath,
      ],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    );
    if (result.error) {
      throw new ReelError(`blender failed: ${result.error.message}`);
    }
    if (result.status !== 0 || !existsSync(metaPath)) {
      throw new ReelError(
        `blender pack exited ${result.status}:\n${(result.stderr || result.stdout).trim()}`,
      );
    }
    const meta = readJson(metaPath) as Record<string, unknown>;
    rmSync(metaPath, { force: true });

    const sceneFrames = Math.max(1, Number(meta.frameEnd ?? 1));
    const frames = rawFrames
      ? wholeNumber("--frames", rawFrames, 1)
      : sceneFrames;
    const engine = (rawEngine ?? meta.engine ?? "cycles") as "eevee" | "cycles";
    const samples = rawSamples
      ? wholeNumber("--samples", rawSamples, 1)
      : Math.max(1, Number(meta.samples ?? 64));
    const percent = rawPercent
      ? wholeNumber("--percent", rawPercent, 1)
      : Math.max(1, Number(meta.percent ?? 100));
    const defaultShotName =
      basename(dirname(blend)) !== "." && basename(dirname(blend)) !== ""
        ? basename(dirname(blend))
        : basename(blend, ".blend");
    const shotName = text(values, "shot-name") ?? defaultShotName;

    const manifest: BundleManifest = {
      schema: 1,
      shotName,
      blenderVersion: String(meta.blenderVersion ?? "unknown"),
      blenderMinor: String(meta.blenderMinor ?? ""),
      engine,
      samples,
      percent,
      step,
      frames,
      frameStart: Number(meta.frameStart ?? 1),
      frameEnd: Number(meta.frameEnd ?? frames),
      resolution: Array.isArray(meta.resolution)
        ? [Number(meta.resolution[0]), Number(meta.resolution[1])]
        : [1920, 1080],
      fps: Number(meta.fps ?? 60),
      blend: "shot.blend",
      media: Array.isArray(meta.media) ? meta.media.map(String) : [],
      ...(chunkSize ? { chunks: planChunks(frames, chunkSize, step) } : {}),
    };

    writeFileSync(
      join(stageDir, "bundle.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    createArchive(stageDir, out);

    const bytes = statSync(out).size;
    const sha256 = sha256File(out);
    if (jsonOutput) {
      console.log(
        JSON.stringify({ out, sha256, bytes, bundle: manifest }, null, 2),
      );
    } else {
      const chunkNote = manifest.chunks
        ? `, ${manifest.chunks.length} chunks`
        : "";
      console.log(
        `${shotName} PACKED: ${out} (${(bytes / (1024 * 1024)).toFixed(2)} MiB, sha256 ${sha256.slice(0, 12)}, ${frames} frames, ${manifest.media.length} external media${chunkNote})`,
      );
    }
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

function handleRender(values: Record<string, string | boolean | undefined>) {
  const bundlePath = required(values, "bundle");
  const startFrame = wholeNumber("--start", required(values, "start"), 1);
  const endFrame = wholeNumber("--end", required(values, "end"), 1);
  if (endFrame < startFrame) {
    throw new UsageError(
      `--end (${endFrame}) must be greater than or equal to --start (${startFrame})`,
    );
  }
  const outArchive = text(values, "out");
  const outDir = text(values, "out-dir");
  if (!outArchive && !outDir) {
    throw new UsageError("either --out or --out-dir is required");
  }
  const jsonOutput = Boolean(values.json);
  const workBase = text(values, "work") ?? join(tmpdir(), "reel-bundle-cache");
  const { bundleSha256, cacheDir, manifest } = ensureExtractedBundle(
    bundlePath,
    workBase,
  );

  const frames = text(values, "frames")
    ? wholeNumber("--frames", required(values, "frames"), 1)
    : manifest.frames;
  if (endFrame > frames) {
    throw new UsageError(
      `--end (${endFrame}) cannot exceed shot frames (${frames})`,
    );
  }
  const engine = text(values, "engine") ?? manifest.engine;
  if (engine !== "eevee" && engine !== "cycles") {
    throw new UsageError(`--engine: expected eevee or cycles, got ${engine}`);
  }
  const samples = text(values, "samples")
    ? wholeNumber("--samples", required(values, "samples"), 1)
    : manifest.samples;
  const percent = text(values, "percent")
    ? wholeNumber("--percent", required(values, "percent"), 1)
    : manifest.percent;
  const step = text(values, "step")
    ? wholeNumber("--step", required(values, "step"), 1)
    : manifest.step;
  const retries = wholeNumber("--retries", text(values, "retries") ?? "6", 1);
  const blender = text(values, "blender");

  const shotWork = join(cacheDir, "work", manifest.shotName || "shot");
  const renderArgs = [
    "--shot",
    shotWork,
    "--blend",
    join(cacheDir, manifest.blend),
    "--frames",
    String(frames),
    "--start",
    String(startFrame),
    "--end",
    String(endFrame),
    "--engine",
    engine,
    "--samples",
    String(samples),
    "--percent",
    String(percent),
    "--step",
    String(step),
    "--retries",
    String(retries),
  ];
  if (values.fresh) renderArgs.push("--fresh");
  if (!values["allow-version-mismatch"] && manifest.blenderMinor) {
    renderArgs.push("--require-blender", manifest.blenderMinor);
  }
  if (blender) renderArgs.push("--blender", blender);

  const renderShotBin = join(skill, "bin", "reel-render-shot");
  const child = spawnSync(renderShotBin, renderArgs, {
    stdio: jsonOutput ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
  });
  if (jsonOutput && child.stdout) {
    process.stderr.write(child.stdout);
  }
  if (child.error) {
    throw new ReelError(`reel-render-shot failed: ${child.error.message}`);
  }
  if (child.status !== 0) {
    throw new ReelError(
      `render failed for ${manifest.shotName} frames ${startFrame}-${endFrame}`,
      child.status ?? 1,
    );
  }

  const expected = expectedFrameNumbers(startFrame, endFrame, step);
  const gradedDir = join(shotWork, "graded");
  const entries: ChunkFileEntry[] = [];
  const stageDir = outDir
    ? resolve(outDir)
    : mkdtempSync(join(tmpdir(), "reel-bundle-chunk-"));

  try {
    mkdirSync(stageDir, { recursive: true });
    for (const frame of expected) {
      const name = `${String(frame).padStart(4, "0")}.png`;
      const source = join(gradedDir, name);
      if (!existsSync(source) || statSync(source).size === 0) {
        throw new ReelError(`missing rendered frame ${name} in ${gradedDir}`);
      }
      const dest = join(stageDir, name);
      copyFileSync(source, dest);
      entries.push({
        name,
        bytes: statSync(dest).size,
        sha256: sha256File(dest),
      });
    }

    const chunkManifest: ChunkManifest = {
      schema: 1,
      bundleSha256,
      shotName: manifest.shotName,
      start: startFrame,
      end: endFrame,
      step,
      frames: entries.length,
      files: entries,
    };
    writeFileSync(
      join(stageDir, "chunk.json"),
      `${JSON.stringify(chunkManifest, null, 2)}\n`,
    );

    if (outArchive) {
      const target = createArchive(stageDir, outArchive);
      const bytes = statSync(target).size;
      const sha256 = sha256File(target);
      if (jsonOutput) {
        console.log(
          JSON.stringify(
            {
              out: target,
              sha256,
              bytes,
              start: startFrame,
              end: endFrame,
              step,
              frames: entries.length,
              bundleSha256,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(
          `${manifest.shotName} CHUNK DONE: ${entries.length} frames (${startFrame}..${endFrame}) -> ${target} (${(bytes / (1024 * 1024)).toFixed(2)} MiB, sha256 ${sha256.slice(0, 12)})`,
        );
      }
    } else if (jsonOutput) {
      console.log(
        JSON.stringify(
          {
            outDir: stageDir,
            start: startFrame,
            end: endFrame,
            step,
            frames: entries.length,
            bundleSha256,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `${manifest.shotName} CHUNK DONE: ${entries.length} frames (${startFrame}..${endFrame}) in ${stageDir}`,
      );
    }
  } finally {
    if (!outDir) {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }
}

function handleMerge(
  values: Record<string, string | boolean | undefined>,
  chunks: string[],
) {
  if (chunks.length === 0) {
    throw new UsageError("at least one chunk archive or directory is required");
  }
  const shot = resolve(required(values, "shot"));
  const name = basename(shot);
  const frames = wholeNumber("--frames", required(values, "frames"), 1);
  const step = wholeNumber("--step", text(values, "step") ?? "1", 1);
  const overwrite = Boolean(values.overwrite);
  const jsonOutput = Boolean(values.json);

  const gradedDir = join(shot, "graded");
  mkdirSync(gradedDir, { recursive: true });

  const expected = expectedFrameNumbers(1, frames, step);
  const expectedSet = new Set(expected);
  const seenHashes = new Map<number, string>();

  // Record hashes of any frames already present in graded/.
  for (const existing of framesIn(gradedDir, STAGE_EXTENSIONS.graded)) {
    const frameNumber = parseFrameNumber(existing);
    if (frameNumber !== undefined) {
      seenHashes.set(frameNumber, sha256File(existing));
    }
  }

  let copied = 0;
  for (const rawChunk of chunks) {
    const chunkPath = resolve(rawChunk);
    if (!existsSync(chunkPath)) {
      throw new UsageError(`no chunk at ${rawChunk}`);
    }
    const stat = statSync(chunkPath);
    let sourceDir = chunkPath;
    let tempDir: string | undefined;
    try {
      if (stat.isFile()) {
        tempDir = mkdtempSync(join(tmpdir(), "reel-bundle-merge-"));
        extractArchiveSafely(chunkPath, tempDir);
        sourceDir = tempDir;
      }

      const manifestPath = join(sourceDir, "chunk.json");
      if (existsSync(manifestPath)) {
        const chunkMeta = readJson(manifestPath);
        if (isObject(chunkMeta) && Array.isArray(chunkMeta.files)) {
          for (const entry of chunkMeta.files) {
            if (!isObject(entry) || typeof entry.name !== "string") continue;
            const filePath = join(sourceDir, basename(entry.name));
            if (!existsSync(filePath)) {
              throw new ReelError(
                `${rawChunk}: listed frame ${entry.name} is missing`,
              );
            }
            if (
              typeof entry.sha256 === "string" &&
              sha256File(filePath) !== entry.sha256
            ) {
              throw new ReelError(
                `${rawChunk}: checksum mismatch for ${entry.name}`,
              );
            }
          }
        }
      }

      const pngs = framesIn(sourceDir, STAGE_EXTENSIONS.graded);
      if (pngs.length === 0) {
        throw new ReelError(`${rawChunk}: contains no PNG frames`);
      }

      for (const filePath of pngs) {
        const frameNumber = parseFrameNumber(filePath);
        if (frameNumber === undefined || !expectedSet.has(frameNumber)) {
          continue;
        }
        const hash = sha256File(filePath);
        const existingHash = seenHashes.get(frameNumber);
        if (existingHash && existingHash !== hash && !overwrite) {
          throw new ReelError(
            `${rawChunk}: frame ${String(frameNumber).padStart(4, "0")}.png conflicts with an existing frame (pass --overwrite to replace)`,
          );
        }
        const dest = join(gradedDir, basename(filePath));
        if (!existingHash || overwrite) {
          copyFileSync(filePath, dest);
          seenHashes.set(frameNumber, hash);
          copied++;
        }
      }
    } finally {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    }
  }

  const missing = expected.filter((frame) => {
    const file = join(gradedDir, `${String(frame).padStart(4, "0")}.png`);
    const stat = statSync(file, { throwIfNoEntry: false });
    return !stat || !stat.isFile() || stat.size === 0;
  });

  if (missing.length > 0) {
    const summary = formatMissingRanges(missing);
    if (jsonOutput) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            shot: gradedDir,
            present: expected.length - missing.length,
            expected: expected.length,
            missing,
            missingRanges: summary,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `${name} INCOMPLETE: ${expected.length - missing.length}/${expected.length} graded frames, missing: ${summary}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          shot: gradedDir,
          frames: expected.length,
          copied,
          chunks: chunks.length,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `${name} MERGED: ${expected.length}/${expected.length} graded frames in ${gradedDir}`,
    );
  }
}

await main(
  {
    name: "reel-bundle",
    help: HELP,
    options: {
      blend: { type: "string" },
      bundle: { type: "string" },
      out: { type: "string" },
      "out-dir": { type: "string" },
      shot: { type: "string" },
      "shot-name": { type: "string" },
      frames: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      engine: { type: "string" },
      samples: { type: "string" },
      percent: { type: "string" },
      step: { type: "string" },
      chunk: { type: "string" },
      retries: { type: "string" },
      work: { type: "string" },
      blender: { type: "string" },
      fresh: { type: "boolean" },
      overwrite: { type: "boolean" },
      "allow-version-mismatch": { type: "boolean" },
      json: { type: "boolean" },
    },
  },
  (values, positionals) => {
    const [subcommand, ...rest] = positionals;
    if (subcommand === "pack") {
      if (rest.length > 0) {
        throw new UsageError(`unexpected arguments: ${rest.join(" ")}`);
      }
      handlePack(values);
    } else if (subcommand === "render") {
      if (rest.length > 0) {
        throw new UsageError(`unexpected arguments: ${rest.join(" ")}`);
      }
      handleRender(values);
    } else if (subcommand === "merge") {
      handleMerge(values, rest);
    } else {
      throw new UsageError(
        `expected subcommand pack, render, or merge${subcommand ? `, got ${subcommand}` : ""}`,
      );
    }
  },
);
