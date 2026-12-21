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
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCameraProfile, type CameraProfile } from "./reel.cameras.mts";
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
import { filmFrames, readCuts, shotsDirectory } from "./reel.cuts.mts";

export { resolveCameraProfile, type CameraProfile };

const HELP = `Usage: reel-assemble --out <film.mp4> [options]

Build the film from its graded shots (or directly from 2D screen footage
with --stage edit), in the cut list's order, refusing a film with a
missing, short or long shot.

  --out <file>       the film to write, an .mp4 (required)
  --cuts <file>      the cut list (default: cuts.json)
  --shots <dir>      the shots folder (default: shots beside the cuts)
  --sequence <dir>   where the film-order links go (default: sequence beside the cuts)
  --stage <stage>    which frames to assemble: graded (default) or edit (2D)
  --step <n>         frame stride used during draft renders, e.g. 2 for 30 fps from 60 fps cuts (default: 1)
  --size <WxH>       even canvas size for --stage edit (default: 1280x720)
  --pad <px>         padding around each frame for --stage edit (default: 32)
  --bg <color>       backdrop color for --stage edit (default: #0e1118)
  --brief <file>     brief.json to read default camera from (default: brief.json beside --cuts)
  --camera <slug>    optical film-finish profile from cameras.json (or "none" to disable)
  --audio <file>     a sound track; without it the film has no audio stream
  --codec <name>     video codec: hevc (default, 10-bit hvc1) or h264 (8-bit yuv420p)
  --crf <n>          encoder quality, lower is better (default: 8 for hevc, 14 for h264)`;

export type VideoCodec = "hevc" | "h264";

const COLOR = /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|[a-zA-Z]+)$/;

const BT709_SCALE =
  "scale=in_range=full:out_color_matrix=bt709:out_range=tv:flags=spline+accurate_rnd+full_chroma_int";

const BT709_COLOR_ARGS = [
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "bt709",
  "-color_range",
  "tv",
  "-movflags",
  "+faststart+write_colr",
] as const;

/**
 * Resolves the ffmpeg video codec, pixel format, quality, and BT.709 color tags.
 *
 * @param codec Target codec (`hevc` 10-bit default, or `h264` 8-bit).
 * @param crf Quality factor string.
 */
export function buildVideoCodecArgs(codec: VideoCodec, crf: string): string[] {
  if (codec === "h264") {
    return [
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-tune",
      "grain",
      "-crf",
      crf,
      "-pix_fmt",
      "yuv420p",
      ...BT709_COLOR_ARGS,
    ];
  }
  return [
    "-c:v",
    "libx265",
    "-tag:v",
    "hvc1",
    "-preset",
    "slow",
    "-tune",
    "grain",
    "-crf",
    crf,
    "-pix_fmt",
    "yuv420p10le",
    ...BT709_COLOR_ARGS,
  ];
}

export interface CameraPostFilterOptions {
  /** Frame width in pixels (required for clumped grain). */
  width?: number;
  /** Frame height in pixels (required for clumped grain). */
  height?: number;
  /** Frame rate in fps (used by clumped grain noise source, default 60). */
  fps?: number;
  /** Optional preceding video filter chain (e.g. padding or scaling). */
  baseFilter?: string;
  /** Target codec (`hevc` keeps 10-bit `yuv420p10le`, `h264` outputs `yuv420p`). */
  codec?: VideoCodec;
}

export interface CameraPostFilter {
  /** Whether ffmpeg should receive `-vf` or `-filter_complex` + `-map`. */
  kind: "vf" | "filter_complex";
  /** The ffmpeg filter expression. */
  filter: string;
  /** Output pad label when `kind === "filter_complex"`. */
  map?: string;
  /** Extra BT.709 color-tag and faststart arguments for ffmpeg. */
  outputArgs: string[];
}

/**
 * Builds the ffmpeg finishing filter chain (full-range RGB vignette -> explicit
 * BT.709 conversion -> film grain -> target YUV pixel format) and BT.709 color
 * tags for an active camera profile.
 *
 * Vignette runs in full-range `rgb24` before BT.709 conversion so ffmpeg never
 * silently downgrades a 10-bit stream to 8-bit limited-range YUV.
 *
 * @param profile Resolved camera profile from `cameras.json`.
 * @param options Frame geometry, fps, codec, and optional preceding filter chain.
 */
export function buildCameraPostFilter(
  profile: CameraProfile,
  options: CameraPostFilterOptions = {},
): CameraPostFilter {
  const codec: VideoCodec = options.codec ?? "hevc";
  const workFmt = codec === "hevc" ? "yuv444p10le" : "yuv444p";
  const outFmt = codec === "hevc" ? "yuv420p10le" : "yuv420p";
  const baseFilter = options.baseFilter?.trim() || undefined;
  const vignette = `vignette=angle=${profile.vignetteAngle}:eval=init:dither=1`;
  const outputArgs = [...BT709_COLOR_ARGS];

  if (profile.grain.kind === "luma") {
    const chain = [
      baseFilter,
      "format=rgb24",
      vignette,
      BT709_SCALE,
      `format=${workFmt}`,
      `noise=c0s=${profile.grain.strength}:c0f=t+u`,
      `format=${outFmt}`,
    ].filter((part): part is string => Boolean(part));
    return {
      kind: "vf",
      filter: chain.join(","),
      outputArgs,
    };
  }

  const rawWidth = options.width;
  const rawHeight = options.height;
  if (
    typeof rawWidth !== "number" ||
    typeof rawHeight !== "number" ||
    !Number.isFinite(rawWidth) ||
    !Number.isFinite(rawHeight) ||
    rawWidth < 2 ||
    rawHeight < 2
  ) {
    throw new UsageError(
      `camera profile ${profile.slug} requires frame dimensions (width, height >= 2) for clumped grain`,
    );
  }
  const width = Math.ceil(rawWidth / 2) * 2;
  const height = Math.ceil(rawHeight / 2) * 2;
  const halfW = Math.max(2, Math.floor(width / 2));
  const halfH = Math.max(2, Math.floor(height / 2));
  const fps = options.fps ?? 60;
  const basePrefix = baseFilter ? `${baseFilter},` : "";

  const filter = [
    `[0:v]${basePrefix}format=rgb24,${vignette},${BT709_SCALE},format=${workFmt}[base]`,
    `color=0x808080:s=${halfW}x${halfH}:r=${fps},format=yuv444p,noise=c0s=${profile.grain.noiseStrength}:c0f=t,scale=${width}:${height}:flags=bicubic,format=${workFmt}[grain]`,
    `[base][grain]blend=all_mode=grainmerge:all_opacity=${profile.grain.opacity}:shortest=1,format=${outFmt}[vout]`,
  ].join(";");

  return {
    kind: "filter_complex",
    filter,
    map: "[vout]",
    outputArgs,
  };
}

/**
 * Reads the pixel dimensions of a PNG frame from its IHDR chunk, falling back
 * to `ffprobe` for non-PNG inputs.
 *
 * @param framePath Path to the first frame image.
 */
function probeFrameDimensions(framePath: string): {
  width: number;
  height: number;
} {
  const bytes = readFileSync(framePath);
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes.subarray(12, 16).toString("ascii") === "IHDR"
  ) {
    return {
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  }
  const probed = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=p=0:s=x",
      framePath,
    ],
    { encoding: "utf8" },
  );
  const match = /^(\d+)x(\d+)$/.exec(probed.stdout.trim());
  if (!match) {
    throw new ReelError(
      `cannot determine dimensions of ${framePath}: ${probed.stderr.trim() || "ffprobe failed"}`,
    );
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Resolves the active camera profile from CLI `--camera`, an explicit `--brief`,
 * or a sibling `brief.json` beside `--cuts`.
 */
function selectCameraProfile(
  cameraArg: string | undefined,
  briefArg: string | undefined,
  cutsPath: string,
): CameraProfile | null {
  if (cameraArg !== undefined) {
    return resolveCameraProfile(cameraArg);
  }
  const briefPath = briefArg ?? join(dirname(cutsPath), "brief.json");
  if (!briefArg && !existsSync(briefPath)) return null;
  const brief = readJson(briefPath);
  if (!isObject(brief) || brief.camera === undefined) return null;
  if (typeof brief.camera !== "string") {
    throw new UsageError(`${briefPath}: camera must be a string`);
  }
  return resolveCameraProfile(brief.camera);
}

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
 * @param camera Optional active camera post-finish profile.
 * @param audio Optional audio track path.
 * @param partial The temporary output file beside the final target.
 * @param outPath The requested output path, for error messages.
 */
function encodeEdit2d(
  film: { name: string; files: string[] }[],
  fps: number,
  canvas: { width: number; height: number; pad: number; bg: string },
  codec: VideoCodec,
  crf: string,
  camera: CameraProfile | null,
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
  const baseFilter = [
    `scale=${innerW}:${innerH}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${canvas.width}:${canvas.height}:(ow-iw)/2:(oh-ih)/2:color=${canvas.bg}`,
    "setsar=1",
  ].join(",");

  const post = camera
    ? buildCameraPostFilter(camera, {
        width: canvas.width,
        height: canvas.height,
        fps,
        baseFilter,
        codec,
      })
    : null;
  const outFmt = codec === "hevc" ? "yuv420p10le" : "yuv420p";
  const codecArgs = buildVideoCodecArgs(codec, crf);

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
      const filterArgs = post
        ? post.kind === "filter_complex"
          ? ["-filter_complex", post.filter, "-map", post.map!]
          : ["-vf", post.filter]
        : ["-vf", `${baseFilter},${BT709_SCALE},format=${outFmt}`];
      const shotEncode = spawnSync(
        "ffmpeg",
        [
          ...["-loglevel", "error", "-y"],
          ...["-framerate", String(fps)],
          ...["-i", join(shotSequence, `%06d${ext}`)],
          ...filterArgs,
          ...codecArgs,
          "-an",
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
        ...[
          "-c:v",
          "copy",
          ...(codec === "hevc" ? ["-tag:v", "hvc1"] : []),
          "-movflags",
          "+faststart+write_colr",
        ],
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

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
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
        step: { type: "string", default: "1" },
        size: { type: "string", default: "1280x720" },
        pad: { type: "string", default: "32" },
        bg: { type: "string", default: "#0e1118" },
        brief: { type: "string" },
        camera: { type: "string" },
        audio: { type: "string" },
        codec: { type: "string", default: "hevc" },
        crf: { type: "string" },
      },
    },
    (values) => {
      const outPath = required(values, "out");
      const cutsPath = required(values, "cuts");
      const stage = required(values, "stage");
      const audio = text(values, "audio");
      const codecRaw = required(values, "codec");
      if (codecRaw !== "hevc" && codecRaw !== "h264") {
        throw new UsageError(
          `--codec: expected hevc or h264, got ${codecRaw}`,
        );
      }
      const codec: VideoCodec = codecRaw;
      const crf = text(values, "crf") ?? (codec === "hevc" ? "8" : "14");
      if (extname(outPath) !== ".mp4") {
        throw new UsageError(`--out: expected an .mp4 file, got ${outPath}`);
      }
      if (stage !== "edit" && stage !== "graded") {
        throw new UsageError(`--stage: expected edit or graded, got ${stage}`);
      }
      const frameStep = wholeNumber("--step", required(values, "step"), 1);
      if (stage === "edit" && frameStep > 1) {
        throw new UsageError(
          "--step above 1 is only supported with --stage graded",
        );
      }
      if (audio && !existsSync(audio)) {
        throw new UsageError(`--audio: no file at ${audio}`);
      }
      const camera = selectCameraProfile(
        text(values, "camera"),
        text(values, "brief"),
        cutsPath,
      );
      const canvas =
        stage === "edit"
          ? parseCanvas(
              required(values, "size"),
              required(values, "pad"),
              required(values, "bg"),
            )
          : undefined;

      const cuts = readCuts(cutsPath);
      const effectiveFps = cuts.fps / frameStep;
      const film = filmFrames(
        cuts,
        shotsDirectory(cutsPath, text(values, "shots")),
        stage,
        frameStep,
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
          codec,
          crf,
          camera,
          audio,
          partial,
          outPath,
        );
      } else {
        const sequence = resolve(
          text(values, "sequence") ?? join(dirname(cutsPath), "sequence"),
        );
        linkSequence(sequence, files);

        // 4:2:0 encoding needs even dimensions; a scaled draft may be odd.
        const padFilter = "pad=ceil(iw/2)*2:ceil(ih/2)*2";
        const outFmt = codec === "hevc" ? "yuv420p10le" : "yuv420p";
        const codecArgs = buildVideoCodecArgs(codec, crf);
        let ffmpegArgs: string[];
        if (camera) {
          const dims =
            camera.grain.kind === "clumped"
              ? probeFrameDimensions(files[0]!)
              : undefined;
          const post = buildCameraPostFilter(camera, {
            width: dims?.width,
            height: dims?.height,
            fps: effectiveFps,
            baseFilter: padFilter,
            codec,
          });
          const filterArgs =
            post.kind === "filter_complex"
              ? ["-filter_complex", post.filter, "-map", post.map!]
              : ["-vf", post.filter];
          const audioArgs = audio
            ? [
                ...(post.kind === "filter_complex" ? ["-map", "1:a"] : []),
                "-c:a",
                "aac",
                "-shortest",
              ]
            : ["-an"];
          ffmpegArgs = [
            ...["-loglevel", "error", "-y"],
            ...["-framerate", String(effectiveFps)],
            ...["-i", join(sequence, "%06d.png")],
            ...(audio ? ["-i", audio] : []),
            ...filterArgs,
            ...codecArgs,
            ...audioArgs,
            partial,
          ];
        } else {
          ffmpegArgs = [
            ...["-loglevel", "error", "-y"],
            ...["-framerate", String(effectiveFps)],
            ...["-i", join(sequence, "%06d.png")],
            ...(audio ? ["-i", audio] : []),
            ...["-vf", `${padFilter},${BT709_SCALE},format=${outFmt}`],
            ...codecArgs,
            ...(audio ? ["-c:a", "aac", "-shortest"] : ["-an"]),
            partial,
          ];
        }

        const encode = spawnSync("ffmpeg", ffmpegArgs, { encoding: "utf8" });
        if (encode.error || encode.status !== 0) {
          rmSync(partial, { force: true });
          throw new ReelError(
            `ffmpeg failed, ${outPath} is unchanged: ${encode.error?.message ?? encode.stderr.trim()}`,
          );
        }
      }
      renameSync(partial, out);

      const seconds = (files.length / effectiveFps).toFixed(2);
      const stepNote = frameStep > 1 ? `, step ${frameStep}` : "";
      const cameraNote = camera ? `, camera ${camera.slug}` : "";
      console.log(
        `${outPath}: ${film.length} shots, ${files.length} frames, ${seconds} s at ${effectiveFps} fps, ${audio ? "with sound" : "no sound"}${stepNote}${cameraNote}`,
      );
    },
  );
}
