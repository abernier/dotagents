// reel-storyboard: validate a film's drawn storyboard (storyboard.json) and
// render a studio-standard shooting board (HTML + optional PNG) before capture
// or 3D rendering begins.
//
// Grounded in cinema and commercial pre-production standards:
// - Pixar / Disney Beat-to-Continuity Boards: 3-value tonal hierarchy
//   (studio background / neutral hardware / active UI) + 1 focal accent.
// - Mark Simon (Storyboards: Motion in Art): two-system arrow grammar —
//   solid filled arrows for UI/subject action, hollow/outlined arrows &
//   dashed target boxes for camera motion.
// - Steven D. Katz (Film Directing Shot by Shot): compact top-down overhead
//   blocking inset (backdrop, device plane, camera A->B path, key light) for 3D.
// - AICP / Commercial Shooting Board: 6-field panel metadata (Panel ID & beat,
//   shot size/optics, camera move, running timecode + frames, action, audio/out).
//
// Exit 0 on success, 1 when storyboard.json is invalid or rasterization fails,
// 125 on bad arguments or unreadable files.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  isObject,
  main,
  ReelError,
  readJson,
  text,
  UsageError,
  wholeNumber,
} from "./reel.cli.mts";

const HELP = `Usage: reel-storyboard [storyboard.json] [options]

Validate a pre-capture drawn storyboard and render an architectural 3-value
shooting board (standalone HTML, plus optional PNG raster).

  --out <file>         write HTML shooting board (default: storyboard.html beside input)
  --png <file>         also rasterize the shooting board to PNG via headless Chrome
  --panels-dir <dir>   write one standalone HTML artboard per panel (P01.html, P02.html, ...)
  --theme-css <file>   overlay a brand/look stylesheet (e.g. @pmndre/brand storyboard.css)
  --brand-mark <file>  inline an SVG brand mark in the sheet header
  --polarity <mode>    override sheet polarity: light or dark
  --columns <1-4>      override panel columns per row
  --check              validate storyboard.json only (exit 0 if valid, 1 if invalid)
  --init-from <brief>  bootstrap storyboard.json from an existing brief.json`;

export const SHOT_SIZES = ["ECU", "CU", "MCU", "MS", "WS", "2D"] as const;
export const ASPECTS = ["16:9", "9:16", "1:1", "4:3"] as const;
export const POLARITIES = ["light", "dark"] as const;
export const DEVICE_TYPES = ["laptop", "desktop", "tablet", "phone", "2d"] as const;
export const ANCHORS = [
  "left",
  "right",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
  "center",
  "full",
] as const;
export const ELEMENT_KINDS = [
  "sidebar",
  "header",
  "card",
  "modal",
  "popover",
  "toast",
  "list",
  "input",
  "canvas",
  "badge",
  "focus",
] as const;
export const UI_ARROW_KINDS = ["move", "tap", "swipe", "scroll", "drag"] as const;
export const CAMERA_ARROW_KINDS = [
  "dolly-in",
  "dolly-out",
  "pan-left",
  "pan-right",
  "tilt-up",
  "tilt-down",
  "arc-left",
  "arc-right",
  "rack-focus",
  "static",
] as const;
export const KEY_LIGHTS = ["left", "right", "top-left", "top-right", "back"] as const;

export type ShotSize = (typeof SHOT_SIZES)[number];
export type Aspect = (typeof ASPECTS)[number];
export type Polarity = (typeof POLARITIES)[number];
export type DeviceType = (typeof DEVICE_TYPES)[number];
export type Anchor = (typeof ANCHORS)[number];
export type ElementKind = (typeof ELEMENT_KINDS)[number];
export type UiArrowKind = (typeof UI_ARROW_KINDS)[number];
export type CameraArrowKind = (typeof CAMERA_ARROW_KINDS)[number];
export type KeyLightSide = (typeof KEY_LIGHTS)[number];

export interface StoryboardElement {
  kind: ElementKind;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  highlight?: boolean;
}

export interface UiArrow {
  kind: UiArrowKind;
  from: [number, number];
  to?: [number, number];
  label?: string;
}

export interface CameraArrow {
  kind: CameraArrowKind;
  label?: string;
}

export interface BlockingDiagram {
  deviceAngle: number;
  cameraFrom: [number, number];
  cameraTo: [number, number];
  keyLight: KeyLightSide;
}

export interface PanelFrame {
  anchor: Anchor;
  tilt: number;
  uiFill: number;
  elements: StoryboardElement[];
  uiArrows: UiArrow[];
  cameraArrows: CameraArrow[];
  blocking: BlockingDiagram | false;
}

export interface NormalizedPanel {
  index: number;
  id: string;
  shot: string;
  beat: string;
  duration: number;
  startSec: number;
  endSec: number;
  frames: number;
  shotSize: ShotSize;
  mode: "3d" | "2d";
  device: string;
  deviceType: DeviceType;
  lens: string;
  cameraMove: string;
  action: string;
  audio: string;
  transition: string;
  notes: string;
  frame: PanelFrame;
}

export interface NormalizedStoryboard {
  title: string;
  subtitle: string;
  aspect: Aspect;
  fps: number;
  direction: string;
  look: string;
  polarity: Polarity;
  lighting: string;
  camera: string;
  brandMark: string;
  columns: number;
  totalDuration: number;
  totalFrames: number;
  panels: NormalizedPanel[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function isUnitPair(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number" &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    value[0] >= 0 &&
    value[0] <= 1 &&
    value[1] >= 0 &&
    value[1] <= 1
  );
}

/** Infers device silhouette type from a device id or label. */
export function inferDeviceType(device: string, mode: "3d" | "2d"): DeviceType {
  if (mode === "2d") return "2d";
  const lower = device.toLowerCase();
  if (/(iphone|pixel|galaxy-s|galaxy-z|phone|mobile)/.test(lower)) return "phone";
  if (/(ipad|tab|tablet)/.test(lower)) return "tablet";
  if (/(display|monitor|xdr|studio-display|desktop|imac)/.test(lower)) return "desktop";
  if (/(macbook|thinkpad|xps|laptop|notebook)/.test(lower)) return "laptop";
  return "laptop";
}

/** Infers Mark Simon camera arrow notation from a free-text cameraMove label. */
export function inferCameraArrows(cameraMove: string): CameraArrow[] {
  const lower = cameraMove.toLowerCase();
  if (/(static|locked|still|fixed|none)/.test(lower)) return [{ kind: "static" }];
  const out: CameraArrow[] = [];
  if (/(dolly[- ]?in|push[- ]?in|zoom[- ]?in|creep[- ]?in|track[- ]?in)/.test(lower)) {
    out.push({ kind: "dolly-in" });
  } else if (/(dolly[- ]?out|pull[- ]?back|zoom[- ]?out|track[- ]?out)/.test(lower)) {
    out.push({ kind: "dolly-out" });
  }
  if (/(arc[- ]?left|orbit[- ]?left)/.test(lower)) {
    out.push({ kind: "arc-left" });
  } else if (/(arc[- ]?right|orbit[- ]?right|arc|orbit)/.test(lower)) {
    out.push({ kind: "arc-right" });
  }
  if (/(pan[- ]?left|truck[- ]?left|slide[- ]?left)/.test(lower)) {
    out.push({ kind: "pan-left" });
  } else if (/(pan[- ]?right|truck[- ]?right|slide[- ]?right)/.test(lower)) {
    out.push({ kind: "pan-right" });
  }
  if (/(tilt[- ]?up|pedestal[- ]?up|crane[- ]?up)/.test(lower)) {
    out.push({ kind: "tilt-up" });
  } else if (/(tilt[- ]?down|pedestal[- ]?down|crane[- ]?down)/.test(lower)) {
    out.push({ kind: "tilt-down" });
  }
  if (/rack[- ]?focus/.test(lower)) {
    out.push({ kind: "rack-focus" });
  }
  return out;
}

function defaultElements(deviceType: DeviceType, beat: string): StoryboardElement[] {
  if (deviceType === "phone") {
    return [
      { kind: "header", x: 0.04, y: 0.05, w: 0.92, h: 0.08, label: "header" },
      { kind: "list", x: 0.04, y: 0.16, w: 0.92, h: 0.34, label: "feed" },
      { kind: "focus", x: 0.06, y: 0.54, w: 0.88, h: 0.24, label: beat.slice(0, 26), highlight: true },
      { kind: "input", x: 0.04, y: 0.84, w: 0.92, h: 0.1, label: "composer" },
    ];
  }
  return [
    { kind: "header", x: 0.02, y: 0.03, w: 0.96, h: 0.08, label: "toolbar" },
    { kind: "sidebar", x: 0.02, y: 0.13, w: 0.23, h: 0.84, label: "sidebar" },
    { kind: "list", x: 0.27, y: 0.13, w: 0.71, h: 0.36, label: "workspace" },
    { kind: "focus", x: 0.29, y: 0.53, w: 0.67, h: 0.3, label: beat.slice(0, 30), highlight: true },
    { kind: "input", x: 0.27, y: 0.86, w: 0.71, h: 0.11, label: "input" },
  ];
}

function defaultBlocking(cameraArrows: CameraArrow[], lighting: string): BlockingDiagram {
  const keyLight: KeyLightSide = /north-window|left/i.test(lighting)
    ? "left"
    : /darkfield|rim/i.test(lighting)
      ? "back"
      : "top-left";
  let cameraFrom: [number, number] = [0.42, 0.84];
  let cameraTo: [number, number] = [0.42, 0.84];
  const primary = cameraArrows[0]?.kind;
  if (primary === "dolly-in") {
    cameraFrom = [0.48, 0.88];
    cameraTo = [0.48, 0.66];
  } else if (primary === "dolly-out") {
    cameraFrom = [0.48, 0.66];
    cameraTo = [0.48, 0.88];
  } else if (primary === "arc-left" || primary === "pan-left") {
    cameraFrom = [0.64, 0.84];
    cameraTo = [0.34, 0.8];
  } else if (primary === "arc-right" || primary === "pan-right") {
    cameraFrom = [0.34, 0.84];
    cameraTo = [0.64, 0.8];
  }
  return { deviceAngle: -6, cameraFrom, cameraTo, keyLight };
}

/**
 * Validates raw parsed JSON against the drawn storyboard schema and returns
 * either a normalized storyboard or a list of concrete field errors.
 */
export function validateStoryboard(
  raw: unknown,
  overrides: { polarity?: string; columns?: number; brandMark?: string } = {},
): { storyboard?: NormalizedStoryboard; problems: string[] } {
  const problems: string[] = [];
  if (!isObject(raw)) {
    return { problems: ["root: expected a JSON object"] };
  }

  const title = nonEmptyString(raw.title);
  if (!title) problems.push("title: expected non-empty text");

  const subtitle = nonEmptyString(raw.subtitle) ?? "";

  let aspect: Aspect = "16:9";
  if (raw.aspect !== undefined) {
    if (typeof raw.aspect === "string" && (ASPECTS as readonly string[]).includes(raw.aspect)) {
      aspect = raw.aspect as Aspect;
    } else {
      problems.push(`aspect: expected one of ${ASPECTS.join(", ")}`);
    }
  }

  let fps = 60;
  if (raw.fps !== undefined) {
    if (typeof raw.fps === "number" && Number.isInteger(raw.fps) && raw.fps > 0) {
      fps = raw.fps;
    } else {
      problems.push("fps: expected a positive whole number");
    }
  }

  const rawPolarity = overrides.polarity ?? raw.polarity;
  let polarity: Polarity = "light";
  if (rawPolarity !== undefined) {
    if (typeof rawPolarity === "string" && (POLARITIES as readonly string[]).includes(rawPolarity)) {
      polarity = rawPolarity as Polarity;
    } else {
      problems.push(`polarity: expected ${POLARITIES.join(" or ")}`);
    }
  }

  const direction = nonEmptyString(raw.direction) ?? "";
  const look = nonEmptyString(raw.look) ?? "";
  const lighting = nonEmptyString(raw.lighting) ?? "";
  const camera = nonEmptyString(raw.camera) ?? "";
  const brandMark = overrides.brandMark ?? nonEmptyString(raw.brandMark) ?? "";

  if (!Array.isArray(raw.panels) || raw.panels.length === 0) {
    problems.push("panels: expected a non-empty list");
    return { problems };
  }

  const seenIds = new Set<string>();
  const panels: NormalizedPanel[] = [];
  let cursor = 0;

  raw.panels.forEach((entry, idx) => {
    const p = `panels[${idx}]`;
    if (!isObject(entry)) {
      problems.push(`${p}: expected an object`);
      return;
    }

    const id = nonEmptyString(entry.id) ?? `P${String(idx + 1).padStart(2, "0")}`;
    if (seenIds.has(id)) {
      problems.push(`${p}.id: duplicate panel id "${id}"`);
    }
    seenIds.add(id);

    const shot = nonEmptyString(entry.shot) ?? `shot-${String(idx + 1).padStart(2, "0")}`;
    const beat = nonEmptyString(entry.beat);
    if (!beat) problems.push(`${p}.beat: expected non-empty text`);

    const duration = entry.duration;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
      problems.push(`${p}.duration: expected a number above 0`);
    }

    const shotSizeRaw = entry.shotSize;
    let shotSize: ShotSize = "CU";
    if (typeof shotSizeRaw === "string" && (SHOT_SIZES as readonly string[]).includes(shotSizeRaw)) {
      shotSize = shotSizeRaw as ShotSize;
    } else {
      problems.push(`${p}.shotSize: expected one of ${SHOT_SIZES.join(", ")}`);
    }

    let mode: "3d" | "2d" = shotSize === "2D" ? "2d" : "3d";
    if (entry.mode !== undefined) {
      if (entry.mode === "3d" || entry.mode === "2d") {
        mode = entry.mode;
      } else {
        problems.push(`${p}.mode: expected 3d or 2d`);
      }
    }

    const device = nonEmptyString(entry.device) ?? (mode === "2d" ? "2d-viewport" : "laptop");
    let deviceType = inferDeviceType(device, mode);
    if (entry.deviceType !== undefined) {
      if (
        typeof entry.deviceType === "string" &&
        (DEVICE_TYPES as readonly string[]).includes(entry.deviceType)
      ) {
        deviceType = entry.deviceType as DeviceType;
      } else {
        problems.push(`${p}.deviceType: expected one of ${DEVICE_TYPES.join(", ")}`);
      }
    }

    const lens = nonEmptyString(entry.lens) ?? "";
    const cameraMove = nonEmptyString(entry.cameraMove);
    if (!cameraMove) problems.push(`${p}.cameraMove: expected non-empty text`);

    const action = nonEmptyString(entry.action);
    if (!action) problems.push(`${p}.action: expected non-empty text`);

    const audio = nonEmptyString(entry.audio) ?? "Silent";
    const transition = nonEmptyString(entry.transition) ?? "cut";
    const notes = nonEmptyString(entry.notes) ?? "";

    // Optional frame specification
    const rawFrame = entry.frame;
    let anchor: Anchor = mode === "2d" ? "full" : "top-left";
    let tilt = mode === "2d" ? 0 : -4;
    let uiFill = mode === "2d" ? 0.94 : 0.84;
    let elements: StoryboardElement[] | undefined;
    let uiArrows: UiArrow[] = [];
    let cameraArrows: CameraArrow[] | undefined;
    let blocking: BlockingDiagram | false | undefined;

    if (rawFrame !== undefined) {
      if (!isObject(rawFrame)) {
        problems.push(`${p}.frame: expected an object`);
      } else {
        if (rawFrame.anchor !== undefined) {
          if (typeof rawFrame.anchor === "string" && (ANCHORS as readonly string[]).includes(rawFrame.anchor)) {
            anchor = rawFrame.anchor as Anchor;
          } else {
            problems.push(`${p}.frame.anchor: expected one of ${ANCHORS.join(", ")}`);
          }
        }
        if (rawFrame.tilt !== undefined) {
          if (typeof rawFrame.tilt === "number" && rawFrame.tilt >= -20 && rawFrame.tilt <= 20) {
            tilt = rawFrame.tilt;
          } else {
            problems.push(`${p}.frame.tilt: expected a number between -20 and 20`);
          }
        }
        if (rawFrame.uiFill !== undefined) {
          if (typeof rawFrame.uiFill === "number" && rawFrame.uiFill >= 0.4 && rawFrame.uiFill <= 1) {
            uiFill = rawFrame.uiFill;
          } else {
            problems.push(`${p}.frame.uiFill: expected a number between 0.4 and 1.0`);
          }
        }
        if (rawFrame.elements !== undefined) {
          if (!Array.isArray(rawFrame.elements)) {
            problems.push(`${p}.frame.elements: expected a list`);
          } else {
            elements = [];
            rawFrame.elements.forEach((el, elIdx) => {
              const ep = `${p}.frame.elements[${elIdx}]`;
              if (!isObject(el)) {
                problems.push(`${ep}: expected an object`);
                return;
              }
              if (typeof el.kind !== "string" || !(ELEMENT_KINDS as readonly string[]).includes(el.kind)) {
                problems.push(`${ep}.kind: expected one of ${ELEMENT_KINDS.join(", ")}`);
                return;
              }
              const nums = [el.x, el.y, el.w, el.h];
              if (
                !nums.every((n) => typeof n === "number" && Number.isFinite(n)) ||
                (el.x as number) < 0 ||
                (el.y as number) < 0 ||
                (el.w as number) <= 0 ||
                (el.h as number) <= 0
              ) {
                problems.push(`${ep}: expected finite x>=0, y>=0, w>0, h>0`);
                return;
              }
              elements!.push({
                kind: el.kind as ElementKind,
                x: el.x as number,
                y: el.y as number,
                w: el.w as number,
                h: el.h as number,
                label: nonEmptyString(el.label),
                highlight: Boolean(el.highlight),
              });
            });
          }
        }
        if (rawFrame.uiArrows !== undefined) {
          if (!Array.isArray(rawFrame.uiArrows)) {
            problems.push(`${p}.frame.uiArrows: expected a list`);
          } else {
            rawFrame.uiArrows.forEach((ar, arIdx) => {
              const ap = `${p}.frame.uiArrows[${arIdx}]`;
              if (!isObject(ar)) {
                problems.push(`${ap}: expected an object`);
                return;
              }
              const kind = ar.kind ?? "move";
              if (typeof kind !== "string" || !(UI_ARROW_KINDS as readonly string[]).includes(kind)) {
                problems.push(`${ap}.kind: expected one of ${UI_ARROW_KINDS.join(", ")}`);
                return;
              }
              if (!isUnitPair(ar.from)) {
                problems.push(`${ap}.from: expected [x, y] in 0..1`);
                return;
              }
              if (kind !== "tap" && ar.to !== undefined && !isUnitPair(ar.to)) {
                problems.push(`${ap}.to: expected [x, y] in 0..1`);
                return;
              }
              if (kind !== "tap" && ar.to === undefined) {
                problems.push(`${ap}.to: required for "${kind}" arrows`);
                return;
              }
              uiArrows.push({
                kind: kind as UiArrowKind,
                from: ar.from,
                to: ar.to as [number, number] | undefined,
                label: nonEmptyString(ar.label),
              });
            });
          }
        }
        if (rawFrame.cameraArrows !== undefined) {
          if (!Array.isArray(rawFrame.cameraArrows)) {
            problems.push(`${p}.frame.cameraArrows: expected a list`);
          } else {
            cameraArrows = [];
            rawFrame.cameraArrows.forEach((ca, caIdx) => {
              const cp = `${p}.frame.cameraArrows[${caIdx}]`;
              if (typeof ca === "string") {
                if ((CAMERA_ARROW_KINDS as readonly string[]).includes(ca)) {
                  cameraArrows!.push({ kind: ca as CameraArrowKind });
                } else {
                  problems.push(`${cp}: expected one of ${CAMERA_ARROW_KINDS.join(", ")}`);
                }
                return;
              }
              if (!isObject(ca) || typeof ca.kind !== "string" || !(CAMERA_ARROW_KINDS as readonly string[]).includes(ca.kind)) {
                problems.push(`${cp}.kind: expected one of ${CAMERA_ARROW_KINDS.join(", ")}`);
                return;
              }
              cameraArrows!.push({ kind: ca.kind as CameraArrowKind, label: nonEmptyString(ca.label) });
            });
          }
        }
        if (rawFrame.blocking === false) {
          blocking = false;
        } else if (rawFrame.blocking !== undefined) {
          if (!isObject(rawFrame.blocking)) {
            problems.push(`${p}.frame.blocking: expected an object or false`);
          } else {
            const b = rawFrame.blocking;
            const deviceAngle = typeof b.deviceAngle === "number" ? b.deviceAngle : -6;
            const cameraFrom = isUnitPair(b.cameraFrom) ? b.cameraFrom : ([0.44, 0.85] as [number, number]);
            const cameraTo = isUnitPair(b.cameraTo) ? b.cameraTo : cameraFrom;
            let keyLight: KeyLightSide = "top-left";
            if (b.keyLight !== undefined) {
              if (typeof b.keyLight === "string" && (KEY_LIGHTS as readonly string[]).includes(b.keyLight)) {
                keyLight = b.keyLight as KeyLightSide;
              } else {
                problems.push(`${p}.frame.blocking.keyLight: expected one of ${KEY_LIGHTS.join(", ")}`);
              }
            }
            blocking = { deviceAngle, cameraFrom, cameraTo, keyLight };
          }
        }
      }
    }

    const safeDuration = typeof duration === "number" && duration > 0 ? duration : 1;
    const resolvedCamArrows = cameraArrows ?? inferCameraArrows(cameraMove ?? "");
    const resolvedBlocking =
      blocking !== undefined
        ? blocking
        : mode === "3d"
          ? defaultBlocking(resolvedCamArrows, lighting)
          : false;

    const startSec = cursor;
    const endSec = cursor + safeDuration;
    cursor = endSec;

    panels.push({
      index: idx,
      id,
      shot,
      beat: beat ?? "",
      duration: safeDuration,
      startSec,
      endSec,
      frames: Math.max(1, Math.round(safeDuration * fps)),
      shotSize,
      mode,
      device,
      deviceType,
      lens,
      cameraMove: cameraMove ?? "",
      action: action ?? "",
      audio,
      transition,
      notes,
      frame: {
        anchor,
        tilt,
        uiFill,
        elements: elements ?? defaultElements(deviceType, beat ?? ""),
        uiArrows,
        cameraArrows: resolvedCamArrows,
        blocking: resolvedBlocking,
      },
    });
  });

  let columns = overrides.columns ?? (typeof raw.columns === "number" ? raw.columns : panels.length <= 4 ? 2 : 3);
  if (!Number.isInteger(columns) || columns < 1 || columns > 4) {
    problems.push("columns: expected a whole number between 1 and 4");
    columns = 2;
  }

  if (problems.length > 0) {
    return { problems };
  }

  const totalFrames = panels.reduce((sum, item) => sum + item.frames, 0);

  return {
    problems: [],
    storyboard: {
      title: title!,
      subtitle,
      aspect,
      fps,
      direction,
      look,
      polarity,
      lighting,
      camera,
      brandMark,
      columns,
      totalDuration: cursor,
      totalFrames,
      panels,
    },
  };
}

/** Formats seconds as concise cinema timecode `0:02.4`. */
export function formatTimecode(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${mins}:${rem.toFixed(1).padStart(4, "0")}`;
}

function viewBoxForAspect(aspect: Aspect): { w: number; h: number } {
  switch (aspect) {
    case "9:16":
      return { w: 360, h: 640 };
    case "1:1":
      return { w: 480, h: 480 };
    case "4:3":
      return { w: 560, h: 420 };
    case "16:9":
    default:
      return { w: 640, h: 360 };
  }
}

function computeDeviceRect(
  vw: number,
  vh: number,
  deviceType: DeviceType,
  anchor: Anchor,
  uiFill: number,
) {
  if (deviceType === "2d" || anchor === "full") {
    const pad = Math.round((1 - Math.min(0.98, Math.max(0.84, uiFill))) * vw * 0.5);
    return {
      x: pad,
      y: pad,
      w: vw - pad * 2,
      h: vh - pad * 2,
      bezel: 4,
      radius: 4,
    };
  }

  // UI-first framing: active UI fills ~75-90% of the frame with a clear bezel anchor & studio sliver.
  const fill = Math.min(0.94, Math.max(0.55, uiFill));
  let w = Math.round(vw * (deviceType === "phone" ? Math.min(0.56, fill * 0.62) : fill));
  let h = Math.round(vh * (deviceType === "phone" ? Math.min(0.94, fill * 1.06) : fill));
  if (deviceType === "tablet") {
    w = Math.round(vw * Math.min(0.86, fill * 0.96));
    h = Math.round(vh * Math.min(0.9, fill * 1.02));
  }
  const marginX = Math.max(24, Math.round(vw * 0.085));
  const marginY = Math.max(20, Math.round(vh * 0.085));
  let x = marginX;
  let y = marginY;

  switch (anchor) {
    case "top-left":
      x = marginX;
      y = marginY;
      w = vw - marginX + 26;
      h = vh - marginY + 26;
      break;
    case "top-right":
      w = vw - marginX + 26;
      h = vh - marginY + 26;
      x = -26;
      y = marginY;
      break;
    case "bottom-left":
      w = vw - marginX + 26;
      h = vh - marginY + 26;
      x = marginX;
      y = -26;
      break;
    case "bottom-right":
      w = vw - marginX + 26;
      h = vh - marginY + 26;
      x = -26;
      y = -26;
      break;
    case "left":
      x = marginX;
      y = Math.round((vh - h) / 2);
      w = vw - marginX + 28;
      break;
    case "right":
      w = vw - marginX + 28;
      x = -28;
      y = Math.round((vh - h) / 2);
      break;
    case "center":
    default:
      x = Math.round((vw - w) / 2);
      y = Math.round((vh - h) / 2);
      break;
  }

  if (deviceType === "phone" && anchor !== "center") {
    w = Math.round(vw * 0.44);
    h = Math.round(vh * 0.96);
    x = anchor.includes("right") ? vw - w - marginX : anchor.includes("left") ? marginX + 24 : Math.round((vw - w) / 2);
    y = Math.round(vh * 0.07);
  }

  const bezel = deviceType === "phone" ? 12 : deviceType === "tablet" ? 14 : 16;
  const radius = deviceType === "phone" ? 28 : deviceType === "tablet" ? 18 : 14;
  return { x, y, w, h, bezel, radius };
}

function renderElementSvg(
  el: StoryboardElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): string {
  const x = sx + el.x * sw;
  const y = sy + el.y * sh;
  const w = Math.max(8, el.w * sw);
  const h = Math.max(8, el.h * sh);
  const hi = Boolean(el.highlight || el.kind === "focus");
  const fill = hi
    ? "var(--sb-accent-soft)"
    : el.kind === "sidebar" || el.kind === "header"
      ? "var(--sb-val2-soft)"
      : el.kind === "modal" || el.kind === "popover" || el.kind === "toast"
        ? "var(--sb-val3-card)"
        : "var(--sb-val3-muted)";
  const stroke = hi ? "var(--sb-accent)" : "var(--sb-ink-soft)";
  const strokeWidth = hi ? 1.8 : 1;
  const r = el.kind === "badge" ? Math.min(8, h / 2) : el.kind === "modal" || el.kind === "popover" || el.kind === "toast" ? 6 : 3;

  const parts: string[] = [];
  parts.push(
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`,
  );

  // Architectural skeleton lines inside generic UI containers for immediate readability
  if (el.kind === "sidebar") {
    const rows = Math.min(6, Math.max(2, Math.floor((h - 24) / 18)));
    for (let i = 0; i < rows; i++) {
      const ry = y + 20 + i * 16;
      if (ry + 5 > y + h - 6) break;
      const rw = w * (i % 2 === 0 ? 0.68 : 0.52);
      parts.push(
        `<rect x="${(x + 8).toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="5" rx="1.5" fill="var(--sb-ink-faint)"/>`,
      );
    }
  } else if (el.kind === "list") {
    const rows = Math.min(4, Math.max(2, Math.floor((h - 18) / 22)));
    for (let i = 0; i < rows; i++) {
      const ry = y + 18 + i * 20;
      if (ry + 6 > y + h - 6) break;
      parts.push(
        `<rect x="${(x + 10).toFixed(1)}" y="${ry.toFixed(1)}" width="${(w * (0.78 - i * 0.1)).toFixed(1)}" height="6" rx="2" fill="var(--sb-ink-faint)"/>`,
      );
    }
  } else if (el.kind === "header") {
    parts.push(
      `<circle cx="${(x + 11).toFixed(1)}" cy="${(y + h / 2).toFixed(1)}" r="2.6" fill="var(--sb-ink-faint)"/>`,
      `<circle cx="${(x + 20).toFixed(1)}" cy="${(y + h / 2).toFixed(1)}" r="2.6" fill="var(--sb-ink-faint)"/>`,
      `<circle cx="${(x + 29).toFixed(1)}" cy="${(y + h / 2).toFixed(1)}" r="2.6" fill="var(--sb-ink-faint)"/>`,
    );
  }

  if (el.label) {
    const lx = el.kind === "header" ? x + 40 : x + 8;
    const ly = el.kind === "header" ? y + h / 2 + 3.5 : y + 13;
    parts.push(
      `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="sb-el-label${hi ? " is-hi" : ""}">${escapeHtml(el.label.slice(0, 34))}</text>`,
    );
  }
  return parts.join("");
}

function renderUiArrowsSvg(arrows: UiArrow[], vw: number, vh: number, markerId: string): string {
  return arrows
    .map((arrow) => {
      const x1 = arrow.from[0] * vw;
      const y1 = arrow.from[1] * vh;
      const parts: string[] = [];

      if (arrow.kind === "tap") {
        parts.push(
          `<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="15" fill="none" stroke="var(--sb-accent)" stroke-width="1.5" stroke-dasharray="3 3"/>`,
          `<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="8" fill="var(--sb-accent-soft)" stroke="var(--sb-accent)" stroke-width="2"/>`,
          `<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="2.8" fill="var(--sb-accent)"/>`,
        );
        if (arrow.label) {
          parts.push(
            `<text x="${(x1 + 19).toFixed(1)}" y="${(y1 + 4).toFixed(1)}" class="sb-arrow-label">${escapeHtml(arrow.label)}</text>`,
          );
        }
        return parts.join("");
      }

      const [tx, ty] = arrow.to ?? arrow.from;
      const x2 = tx * vw;
      const y2 = ty * vh;
      parts.push(
        `<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="3.8" fill="var(--sb-accent)"/>`,
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--sb-accent)" stroke-width="2.8" stroke-linecap="round" marker-end="url(#${markerId})"/>`,
      );
      if (arrow.label) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2 - 8;
        parts.push(
          `<text x="${mx.toFixed(1)}" y="${my.toFixed(1)}" text-anchor="middle" class="sb-arrow-label">${escapeHtml(arrow.label)}</text>`,
        );
      }
      return parts.join("");
    })
    .join("");
}

function renderHollowBlockArrow(x: number, y: number, angleDeg: number, length = 54): string {
  const halfH = 6;
  const shaftL = length - 14;
  const d = `M 0 ${-halfH} L ${shaftL} ${-halfH} L ${shaftL} ${-halfH - 6} L ${length} 0 L ${shaftL} ${halfH + 6} L ${shaftL} ${halfH} L 0 ${halfH} Z`;
  return `<path d="${d}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angleDeg})" class="sb-cam-hollow"/>`;
}

function renderCameraArrowsSvg(arrows: CameraArrow[], vw: number, vh: number): string {
  return arrows
    .map((ca) => {
      if (ca.kind === "static") {
        return `<g class="sb-cam-badge" transform="translate(14 14)">
          <rect x="0" y="0" width="54" height="18" rx="3" fill="var(--sb-badge-bg)" stroke="var(--sb-ink-soft)" stroke-width="1"/>
          <text x="27" y="12.5" text-anchor="middle" class="sb-cam-tag">STATIC</text>
        </g>`;
      }
      if (ca.kind === "dolly-in" || ca.kind === "dolly-out") {
        const insetX = Math.round(vw * 0.14);
        const insetY = Math.round(vh * 0.14);
        const iw = vw - insetX * 2;
        const ih = vh - insetY * 2;
        const inward = ca.kind === "dolly-in";
        const corners: Array<[number, number, number]> = [
          [18, 18, inward ? 30 : 210],
          [vw - 18, 18, inward ? 150 : 330],
          [18, vh - 18, inward ? -30 : 150],
          [vw - 18, vh - 18, inward ? -150 : 30],
        ];
        const cornerArrows = corners
          .map(([cx, cy, deg]) => {
            const ox = inward ? cx : cx + Math.cos((deg * Math.PI) / 180) * -28;
            const oy = inward ? cy : cy + Math.sin((deg * Math.PI) / 180) * -28;
            return renderHollowBlockArrow(ox, oy, deg, 34);
          })
          .join("");
        const tag = escapeHtml(ca.label ?? (inward ? "DOLLY IN" : "DOLLY OUT"));
        return `<g class="sb-cam-motion">
          <rect x="${insetX}" y="${insetY}" width="${iw}" height="${ih}" fill="none" stroke="var(--sb-ink)" stroke-width="1.5" stroke-dasharray="7 5" opacity="0.72"/>
          ${cornerArrows}
          <rect x="${insetX + 8}" y="${insetY + 8}" width="72" height="18" rx="3" fill="var(--sb-badge-bg)" stroke="var(--sb-ink)" stroke-width="1"/>
          <text x="${insetX + 44}" y="${insetY + 20.5}" text-anchor="middle" class="sb-cam-tag">${tag}</text>
        </g>`;
      }
      if (ca.kind === "pan-left") {
        return `<g class="sb-cam-motion">${renderHollowBlockArrow(vw - 26, vh - 26, 180, 62)}</g>`;
      }
      if (ca.kind === "pan-right") {
        return `<g class="sb-cam-motion">${renderHollowBlockArrow(26, vh - 26, 0, 62)}</g>`;
      }
      if (ca.kind === "tilt-up") {
        return `<g class="sb-cam-motion">${renderHollowBlockArrow(vw - 24, vh - 28, -90, 56)}</g>`;
      }
      if (ca.kind === "tilt-down") {
        return `<g class="sb-cam-motion">${renderHollowBlockArrow(vw - 24, 28, 90, 56)}</g>`;
      }
      if (ca.kind === "arc-left" || ca.kind === "arc-right") {
        const right = ca.kind === "arc-right";
        const y = vh - 26;
        const xStart = right ? 28 : 112;
        const xEnd = right ? 112 : 28;
        const cx = 70;
        const cy = vh - 42;
        const head = right
          ? `M ${xEnd - 10} ${y - 9} L ${xEnd + 4} ${y} L ${xEnd - 10} ${y + 9} Z`
          : `M ${xEnd + 10} ${y - 9} L ${xEnd - 4} ${y} L ${xEnd + 10} ${y + 9} Z`;
        return `<g class="sb-cam-motion">
          <path d="M ${xStart} ${y} Q ${cx} ${cy} ${xEnd} ${y}" fill="none" stroke="var(--sb-ink)" stroke-width="6.5" stroke-linecap="round"/>
          <path d="M ${xStart} ${y} Q ${cx} ${cy} ${xEnd} ${y}" fill="none" stroke="var(--sb-badge-bg)" stroke-width="3.2" stroke-linecap="round"/>
          <path d="${head}" class="sb-cam-hollow"/>
          <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="sb-cam-tag">${escapeHtml(ca.label ?? (right ? "ARC R" : "ARC L"))}</text>
        </g>`;
      }
      if (ca.kind === "rack-focus") {
        return `<g class="sb-cam-badge" transform="translate(${vw - 96} 14)">
          <rect x="0" y="0" width="82" height="18" rx="3" fill="var(--sb-badge-bg)" stroke="var(--sb-ink)" stroke-width="1"/>
          <text x="41" y="12.5" text-anchor="middle" class="sb-cam-tag">RACK FOCUS</text>
        </g>`;
      }
      return "";
    })
    .join("");
}

function renderBlockingInsetSvg(blocking: BlockingDiagram, vw: number, vh: number): string {
  const bw = 106;
  const bh = 74;
  const bx = vw - bw - 12;
  const by = vh - bh - 12;

  const cx1 = bx + blocking.cameraFrom[0] * bw;
  const cy1 = by + blocking.cameraFrom[1] * bh;
  const cx2 = bx + blocking.cameraTo[0] * bw;
  const cy2 = by + blocking.cameraTo[1] * bh;
  const moved = Math.hypot(cx2 - cx1, cy2 - cy1) > 2;

  const devX = bx + bw * 0.5;
  const devY = by + bh * 0.34;

  const lightCoords: Record<KeyLightSide, [number, number]> = {
    left: [bx + 14, by + bh * 0.52],
    right: [bx + bw - 14, by + bh * 0.52],
    "top-left": [bx + 18, by + 18],
    "top-right": [bx + bw - 18, by + 18],
    back: [bx + bw * 0.5, by + 13],
  };
  const [lx, ly] = lightCoords[blocking.keyLight];

  return `<g class="sb-blocking">
    <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="var(--sb-badge-bg)" stroke="var(--sb-ink-soft)" stroke-width="1"/>
    <text x="${bx + 6}" y="${by + 11}" class="sb-blocking-title">TOP PLAN</text>
    <line x1="${bx + 10}" y1="${by + 16}" x2="${bx + bw - 10}" y2="${by + 16}" stroke="var(--sb-ink-faint)" stroke-width="1" stroke-dasharray="3 2"/>
    <g transform="translate(${devX.toFixed(1)} ${devY.toFixed(1)}) rotate(${blocking.deviceAngle})">
      <line x1="-18" y1="0" x2="18" y2="0" stroke="var(--sb-ink)" stroke-width="3" stroke-linecap="round"/>
      <line x1="-12" y1="3" x2="12" y2="3" stroke="var(--sb-accent)" stroke-width="1.5"/>
    </g>
    <circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3.2" fill="none" stroke="var(--sb-ink-soft)" stroke-width="1.2"/>
    <line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${devX.toFixed(1)}" y2="${devY.toFixed(1)}" stroke="var(--sb-ink-faint)" stroke-width="0.9" stroke-dasharray="2 2"/>
    <polygon points="${cx2.toFixed(1)},${cy2.toFixed(1)} ${(devX - 15).toFixed(1)},${(devY + 4).toFixed(1)} ${(devX + 15).toFixed(1)},${(devY + 4).toFixed(1)}" fill="var(--sb-accent-soft)" opacity="0.5"/>
    ${
      moved
        ? `<line x1="${cx1.toFixed(1)}" y1="${cy1.toFixed(1)}" x2="${cx2.toFixed(1)}" y2="${cy2.toFixed(1)}" stroke="var(--sb-ink)" stroke-width="1.4" stroke-dasharray="2 2"/>
           <circle cx="${cx1.toFixed(1)}" cy="${cy1.toFixed(1)}" r="2.5" fill="var(--sb-badge-bg)" stroke="var(--sb-ink)" stroke-width="1.2"/>`
        : ""
    }
    <circle cx="${cx2.toFixed(1)}" cy="${cy2.toFixed(1)}" r="3.5" fill="var(--sb-accent)" stroke="var(--sb-ink)" stroke-width="1"/>
  </g>`;
}

function renderPanelSvg(panel: NormalizedPanel, aspect: Aspect): string {
  const { w: vw, h: vh } = viewBoxForAspect(aspect);
  const clipId = `sb-clip-${panel.index}`;
  const hatchId = `sb-hatch-${panel.index}`;
  const arrowId = `sb-ui-arrow-${panel.index}`;

  const dev = computeDeviceRect(vw, vh, panel.deviceType, panel.frame.anchor, panel.frame.uiFill);
  const sx = dev.x + dev.bezel;
  const sy = dev.y + dev.bezel;
  const sw = Math.max(40, dev.w - dev.bezel * 2);
  const sh = Math.max(40, dev.h - dev.bezel * 2);

  const elementsSvg = panel.frame.elements.map((el) => renderElementSvg(el, sx, sy, sw, sh)).join("");
  const uiArrowsSvg = renderUiArrowsSvg(panel.frame.uiArrows, vw, vh, arrowId);
  const camArrowsSvg = renderCameraArrowsSvg(panel.frame.cameraArrows, vw, vh);
  const blockingSvg =
    panel.frame.blocking !== false ? renderBlockingInsetSvg(panel.frame.blocking, vw, vh) : "";

  const deviceDetails =
    panel.deviceType === "phone"
      ? `<rect x="${(sx + sw * 0.36).toFixed(1)}" y="${(sy + 4).toFixed(1)}" width="${(sw * 0.28).toFixed(1)}" height="7" rx="3.5" fill="var(--sb-val2)"/>
         <rect x="${(sx + sw * 0.34).toFixed(1)}" y="${(sy + sh - 7).toFixed(1)}" width="${(sw * 0.32).toFixed(1)}" height="3" rx="1.5" fill="var(--sb-ink-soft)"/>`
      : panel.deviceType === "laptop"
        ? `<rect x="${(sx + sw * 0.44).toFixed(1)}" y="${sy.toFixed(1)}" width="${(sw * 0.12).toFixed(1)}" height="6" rx="2" fill="var(--sb-val2)"/>`
        : "";

  const transformAttr =
    panel.frame.tilt !== 0
      ? ` transform="rotate(${panel.frame.tilt} ${(vw / 2).toFixed(1)} ${(vh / 2).toFixed(1)})"`
      : "";

  return `<svg class="sb-svg" viewBox="0 0 ${vw} ${vh}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeHtml(panel.id)} ${escapeHtml(panel.beat)}">
  <defs>
    <clipPath id="${clipId}"><rect x="0" y="0" width="${vw}" height="${vh}"/></clipPath>
    <pattern id="${hatchId}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="8" stroke="var(--sb-hatch)" stroke-width="1"/>
    </pattern>
    <marker id="${arrowId}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--sb-accent)"/>
    </marker>
  </defs>
  <g clip-path="url(#${clipId})">
    <!-- Value 1: Studio backdrop + architectural thirds guides -->
    <rect x="0" y="0" width="${vw}" height="${vh}" fill="var(--sb-val1)"/>
    <rect x="0" y="0" width="${vw}" height="${vh}" fill="url(#${hatchId})" opacity="0.45"/>
    <line x1="${(vw / 3).toFixed(1)}" y1="0" x2="${(vw / 3).toFixed(1)}" y2="${vh}" stroke="var(--sb-guide)" stroke-width="1"/>
    <line x1="${((vw * 2) / 3).toFixed(1)}" y1="0" x2="${((vw * 2) / 3).toFixed(1)}" y2="${vh}" stroke="var(--sb-guide)" stroke-width="1"/>
    <line x1="0" y1="${(vh / 3).toFixed(1)}" x2="${vw}" y2="${(vh / 3).toFixed(1)}" stroke="var(--sb-guide)" stroke-width="1"/>
    <line x1="0" y1="${((vh * 2) / 3).toFixed(1)}" x2="${vw}" y2="${((vh * 2) / 3).toFixed(1)}" stroke="var(--sb-guide)" stroke-width="1"/>

    <!-- Value 2: Hardware chassis / bezel + Value 3: Active UI schematic -->
    <g${transformAttr}>
      <rect x="${dev.x}" y="${dev.y}" width="${dev.w}" height="${dev.h}" rx="${dev.radius}" fill="var(--sb-val2)" stroke="var(--sb-ink)" stroke-width="1.6"/>
      <rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="${Math.max(2, dev.radius - 6)}" fill="var(--sb-val3)" stroke="var(--sb-ink-soft)" stroke-width="1"/>
      ${elementsSvg}
      ${deviceDetails}
    </g>

    <!-- Mark Simon two-system arrow grammar -->
    ${camArrowsSvg}
    ${uiArrowsSvg}

    <!-- Katz overhead blocking inset (3D shots) -->
    ${blockingSvg}
  </g>
</svg>`;
}

/**
 * Resolves a CSS file and recursively inlines local `@import url(...)` rules
 * while rewriting local asset `url(...)` paths (e.g. `.woff2` fonts) to
 * absolute `file://` URLs so standalone HTML works from any directory.
 */
function inlineCssWithAbsoluteAssets(cssPath: string, seen = new Set<string>()): string {
  const abs = resolve(cssPath);
  if (seen.has(abs)) return "";
  seen.add(abs);
  const dir = dirname(abs);
  let css = readFileSync(abs, "utf8");

  css = css.replace(/@import\s+(?:url\()?["']?([^"')\s]+)["']?\)?\s*;/g, (_m, target: string) => {
    if (/^(https?:|data:|file:)/i.test(target)) return _m;
    const imported = resolve(dir, target);
    if (!existsSync(imported)) return _m;
    return inlineCssWithAbsoluteAssets(imported, seen);
  });

  css = css.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/g, (match, target: string) => {
    if (/^(https?:|data:|file:|#)/i.test(target)) return match;
    const assetPath = resolve(dir, target);
    if (!existsSync(assetPath)) return match;
    return `url("${pathToFileURL(assetPath).href}")`;
  });

  return css;
}

const DEFAULT_CSS = `
:root,
[data-theme="light"] {
  --sb-page-bg: #f4f4f1;
  --sb-card-bg: #ffffff;
  --sb-ink: #171922;
  --sb-ink-soft: rgba(23, 25, 34, 0.56);
  --sb-ink-faint: rgba(23, 25, 34, 0.22);
  --sb-line: rgba(23, 25, 34, 0.14);
  --sb-guide: rgba(23, 25, 34, 0.08);
  --sb-hatch: rgba(23, 25, 34, 0.09);
  --sb-val1: #e4e4df;
  --sb-val2: #c6c8ce;
  --sb-val2-soft: #d7d9de;
  --sb-val3: #fafaf8;
  --sb-val3-card: #ffffff;
  --sb-val3-muted: #f0f1f3;
  --sb-accent: #14967c;
  --sb-accent-soft: rgba(20, 150, 124, 0.16);
  --sb-badge-bg: rgba(250, 250, 248, 0.94);
  --sb-sans: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  --sb-mono: ui-monospace, "SF Mono", Menlo, monospace;
}
[data-theme="dark"] {
  --sb-page-bg: #14161b;
  --sb-card-bg: #1b1e28;
  --sb-ink: #d4e0ec;
  --sb-ink-soft: rgba(212, 224, 236, 0.62);
  --sb-ink-faint: rgba(212, 224, 236, 0.22);
  --sb-line: rgba(212, 224, 236, 0.14);
  --sb-guide: rgba(212, 224, 236, 0.07);
  --sb-hatch: rgba(212, 224, 236, 0.08);
  --sb-val1: #12141a;
  --sb-val2: #282d3b;
  --sb-val2-soft: #222633;
  --sb-val3: #1b1e28;
  --sb-val3-card: #232837;
  --sb-val3-muted: #1e222e;
  --sb-accent: #5de4c7;
  --sb-accent-soft: rgba(93, 228, 199, 0.16);
  --sb-badge-bg: rgba(23, 25, 34, 0.92);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  background: var(--sb-page-bg);
  color: var(--sb-ink);
  font: 400 13px / 1.45 var(--sb-sans);
  padding: 28px 32px 32px;
  -webkit-font-smoothing: antialiased;
}
.sb-sheet { max-width: 1680px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
.sb-header {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 20px;
  padding-bottom: 14px; border-bottom: 1px solid var(--sb-line);
}
.sb-header-left { display: flex; align-items: center; gap: 14px; }
.sb-mark { width: 28px; height: 28px; flex: 0 0 auto; }
.sb-mark svg { width: 100%; height: 100%; display: block; }
.sb-kicker {
  font: 600 10px / 1 var(--sb-mono); letter-spacing: 0.1em; text-transform: uppercase;
  color: var(--sb-accent); margin-bottom: 5px;
}
.sb-title { font: 700 22px / 1.15 var(--sb-sans); letter-spacing: -0.02em; }
.sb-subtitle { font: 400 13px / 1.35 var(--sb-sans); color: var(--sb-ink-soft); margin-top: 3px; }
.sb-meta-strip {
  display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px;
  font: 500 11px / 1 var(--sb-mono); color: var(--sb-ink-soft);
}
.sb-pill {
  padding: 6px 9px; border: 1px solid var(--sb-line); background: var(--sb-card-bg);
  white-space: nowrap;
}
.sb-pill strong { color: var(--sb-ink); font-weight: 600; }
.sb-grid { display: grid; grid-template-columns: repeat(var(--sb-cols, 2), minmax(0, 1fr)); gap: 18px; }
.sb-panel {
  background: var(--sb-card-bg); border: 1px solid var(--sb-line);
  display: flex; flex-direction: column;
}
.sb-panel-head {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  padding: 10px 12px; border-bottom: 1px solid var(--sb-line);
}
.sb-panel-id {
  font: 700 12px / 1 var(--sb-mono); color: var(--sb-accent); letter-spacing: 0.04em;
  margin-right: 8px;
}
.sb-panel-beat { font: 600 13px / 1.25 var(--sb-sans); }
.sb-panel-tc { font: 500 11px / 1 var(--sb-mono); color: var(--sb-ink-soft); white-space: nowrap; }
.sb-stage { position: relative; border-bottom: 1px solid var(--sb-line); background: var(--sb-val1); }
.sb-svg { display: block; width: 100%; height: auto; }
.sb-el-label { font: 600 10px / 1 var(--sb-mono); fill: var(--sb-ink-soft); }
.sb-el-label.is-hi { fill: var(--sb-ink); }
.sb-arrow-label { font: 700 10px / 1 var(--sb-mono); fill: var(--sb-accent); }
.sb-cam-hollow { fill: var(--sb-badge-bg); stroke: var(--sb-ink); stroke-width: 1.8; stroke-linejoin: round; }
.sb-cam-tag { font: 700 9.5px / 1 var(--sb-mono); fill: var(--sb-ink); letter-spacing: 0.05em; }
.sb-blocking-title { font: 700 8px / 1 var(--sb-mono); fill: var(--sb-ink-soft); letter-spacing: 0.06em; }
.sb-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.sb-field {
  padding: 8px 12px; border-bottom: 1px solid var(--sb-line);
  border-right: 1px solid var(--sb-line);
}
.sb-field:nth-child(2n) { border-right: none; }
.sb-field.is-wide { grid-column: 1 / -1; border-right: none; }
.sb-field:last-child { border-bottom: none; }
.sb-field-label {
  font: 600 9.5px / 1 var(--sb-mono); letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--sb-ink-soft); margin-bottom: 4px;
}
.sb-field-val { font: 400 12px / 1.38 var(--sb-sans); color: var(--sb-ink); }
.sb-field-val.is-mono { font-family: var(--sb-mono); font-size: 11px; }
.sb-footer {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
  padding-top: 10px; border-top: 1px solid var(--sb-line);
  font: 500 10.5px / 1.3 var(--sb-mono); color: var(--sb-ink-soft);
}
.sb-legend { display: flex; flex-wrap: wrap; gap: 14px; }
body.sb-single {
  padding: 20px 24px 22px;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}
body.sb-single .sb-sheet {
  width: 100%;
  max-width: none;
  flex: 1;
  gap: 14px;
}
body.sb-single .sb-header {
  padding-bottom: 10px;
  gap: 12px;
}
body.sb-single .sb-title { font-size: 16px; }
body.sb-single .sb-subtitle { font-size: 11.5px; }
body.sb-single .sb-panel { flex: 1; }
body.sb-single .sb-footer { margin-top: auto; padding-top: 8px; }
@media print {
  body { padding: 12mm; }
  .sb-panel { break-inside: avoid; }
}
`;

/** Default artboard CSS width matching the board's column count. */
export function artboardWidthForStoryboard(sb: NormalizedStoryboard): number {
  if (sb.columns <= 1) return 840;
  if (sb.columns === 2) return 1280;
  if (sb.columns === 3) return 1640;
  return 1744;
}

/** Default CSS width for a single-panel artboard frame (e.g. P01.html). */
export function panelFrameWidthForAspect(aspect: Aspect): number {
  return aspect === "9:16" ? 560 : 760;
}

/** Returns a safe filename (e.g. `P01.html`) for a single-panel artboard frame. */
export function panelFrameFilename(panel: NormalizedPanel): string {
  const safe = panel.id.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${safe || `P${String(panel.index + 1).padStart(2, "0")}`}.html`;
}

/** Clamps an artboard dimension to the range supported by canvas/design viewers (200..4096). */
function clampArtboardDimension(value: number): number {
  return Math.min(4096, Math.max(200, Math.ceil(value)));
}

function estimateSinglePanelBlockHeight(
  panel: NormalizedPanel,
  aspect: Aspect,
  panelWidth: number,
): number {
  const vb = viewBoxForAspect(aspect);
  const stageHeight = Math.ceil(panelWidth * (vb.h / vb.w));
  const charsHalf = Math.max(20, Math.floor((panelWidth / 2 - 24) / 6.7));
  const charsWide = Math.max(44, Math.floor((panelWidth - 24) / 6.7));
  const beatChars = Math.max(22, Math.floor((panelWidth - 175) / 7.1));
  const beatLines = Math.max(1, Math.ceil(panel.beat.length / beatChars));
  const panelHeadH = 22 + beatLines * 17;
  const framingText = [panel.shotSize, panel.mode.toUpperCase(), panel.device, panel.lens]
    .filter(Boolean)
    .join(" · ");
  const row1Lines = Math.max(
    1,
    Math.ceil(framingText.length / charsHalf),
    Math.ceil(panel.cameraMove.length / charsHalf),
  );
  const row2Lines = Math.max(1, Math.ceil(panel.action.length / charsWide));
  const row3Lines = Math.max(
    1,
    Math.ceil(panel.audio.length / charsHalf),
    Math.ceil(panel.transition.length / charsHalf),
  );
  const row4H = panel.notes
    ? 30 + Math.max(1, Math.ceil(panel.notes.length / charsWide)) * 17
    : 0;
  const fieldsH = 30 + row1Lines * 16 + (30 + row2Lines * 17) + (30 + row3Lines * 16) + row4H;
  return panelHeadH + stageHeight + fieldsH + 28;
}

/**
 * Estimates the full rendered CSS height of a shooting board at `width` pixels
 * so standalone HTML artboards (e.g. `<meta name="pine-artboard">`) and offline
 * fallbacks never clip bottom rows or long panel descriptions.
 */
export function estimateStoryboardHeight(
  sb: NormalizedStoryboard,
  width = artboardWidthForStoryboard(sb),
): number {
  const padX = 64;
  const padY = 64;
  const gap = 18;
  const sheetWidth = Math.min(Math.max(320, width - padX), 1680);
  const panelWidth = Math.max(260, (sheetWidth - gap * (sb.columns - 1)) / sb.columns);

  const pillCount =
    3 + (sb.direction || sb.look ? 1 : 0) + (sb.lighting ? 1 : 0) + (sb.camera ? 1 : 0);
  const headerHeight =
    96 + (sb.subtitle ? Math.ceil(sb.subtitle.length / 72) * 20 : 0) + (pillCount > 4 ? 32 : 0);
  const footerHeight = 56;

  let gridHeight = 0;
  const rows = Math.ceil(sb.panels.length / sb.columns);
  for (let row = 0; row < rows; row++) {
    let maxPanelH = 0;
    const start = row * sb.columns;
    const end = Math.min(sb.panels.length, start + sb.columns);
    for (let i = start; i < end; i++) {
      const panelH = estimateSinglePanelBlockHeight(sb.panels[i], sb.aspect, panelWidth);
      if (panelH > maxPanelH) maxPanelH = panelH;
    }
    gridHeight += maxPanelH;
    if (row > 0) gridHeight += gap;
  }

  return Math.max(820, Math.ceil(padY + headerHeight + gap + gridHeight + gap + footerHeight + 32));
}

/** Estimates the rendered CSS height for a single-panel artboard frame. */
export function estimatePanelFrameHeight(
  sb: NormalizedStoryboard,
  panel: NormalizedPanel,
  width = panelFrameWidthForAspect(sb.aspect),
): number {
  const panelWidth = Math.max(260, width - 48);
  const panelH = estimateSinglePanelBlockHeight(panel, sb.aspect, panelWidth);
  const headerH = 74;
  const footerH = 44;
  return Math.max(540, Math.ceil(42 + headerH + 14 + panelH + 14 + footerH + 24));
}

/** Updates the `<meta name="pine-artboard" content="WxH">` dimensions inside rendered HTML. */
export function updateArtboardMeta(html: string, width: number, height: number): string {
  const w = clampArtboardDimension(width);
  const h = clampArtboardDimension(height);
  return html.replace(
    /(<meta\s+name="pine-artboard"\s+content=")\d+x\d+(")/i,
    `$1${w}x${h}$2`,
  );
}

function renderPanelArticleHtml(panel: NormalizedPanel, aspect: Aspect): string {
  const framingParts = [panel.shotSize, panel.mode.toUpperCase(), panel.device, panel.lens].filter(
    Boolean,
  );
  const tc = `${formatTimecode(panel.startSec)} -> ${formatTimecode(panel.endSec)} · ${panel.frames}f`;
  const noteField = panel.notes
    ? `<div class="sb-field is-wide"><div class="sb-field-label">Notes</div><div class="sb-field-val">${escapeHtml(panel.notes)}</div></div>`
    : "";
  return `<article class="sb-panel" data-panel-id="${escapeHtml(panel.id)}" data-shot="${escapeHtml(panel.shot)}">
  <header class="sb-panel-head">
    <div><span class="sb-panel-id">${escapeHtml(panel.id)}</span><span class="sb-panel-beat">${escapeHtml(panel.beat)}</span></div>
    <span class="sb-panel-tc">${escapeHtml(tc)}</span>
  </header>
  <div class="sb-stage">${renderPanelSvg(panel, aspect)}</div>
  <div class="sb-fields">
    <div class="sb-field">
      <div class="sb-field-label">Framing &amp; Optics</div>
      <div class="sb-field-val is-mono">${escapeHtml(framingParts.join(" · "))}</div>
    </div>
    <div class="sb-field">
      <div class="sb-field-label">Camera Move</div>
      <div class="sb-field-val is-mono">${escapeHtml(panel.cameraMove)}</div>
    </div>
    <div class="sb-field is-wide">
      <div class="sb-field-label">Action / UI Beat</div>
      <div class="sb-field-val">${escapeHtml(panel.action)}</div>
    </div>
    <div class="sb-field">
      <div class="sb-field-label">Audio / SFX</div>
      <div class="sb-field-val is-mono">${escapeHtml(panel.audio)}</div>
    </div>
    <div class="sb-field">
      <div class="sb-field-label">Out Transition</div>
      <div class="sb-field-val is-mono">${escapeHtml(panel.transition)}</div>
    </div>
    ${noteField}
  </div>
</article>`;
}

function loadBrandMarkHtml(markPath: string | undefined): string {
  if (!markPath || !existsSync(markPath)) return "";
  const rawSvg = readFileSync(markPath, "utf8").trim();
  return rawSvg.startsWith("<svg") ? `<div class="sb-mark">${rawSvg}</div>` : "";
}

/** Renders a normalized storyboard into a standalone HTML shooting board. */
export function renderStoryboardHtml(
  sb: NormalizedStoryboard,
  options: {
    themeCssPath?: string;
    brandMarkPath?: string;
    artboardWidth?: number;
    artboardHeight?: number;
  } = {},
): string {
  const artboardWidth = clampArtboardDimension(
    options.artboardWidth ?? artboardWidthForStoryboard(sb),
  );
  const artboardHeight = clampArtboardDimension(
    options.artboardHeight ?? estimateStoryboardHeight(sb, artboardWidth),
  );
  const themeCss = options.themeCssPath
    ? inlineCssWithAbsoluteAssets(options.themeCssPath)
    : "";
  const markHtml = loadBrandMarkHtml(options.brandMarkPath || sb.brandMark);

  const metaPills: string[] = [
    `<span class="sb-pill"><strong>${sb.panels.length}</strong> panels</span>`,
    `<span class="sb-pill"><strong>${sb.totalDuration.toFixed(1)}s</strong> · ${sb.totalFrames}f @ ${sb.fps}fps</span>`,
    `<span class="sb-pill"><strong>${escapeHtml(sb.aspect)}</strong></span>`,
  ];
  if (sb.direction || sb.look) {
    const da = [sb.direction, sb.look].filter(Boolean).join(" / ");
    metaPills.push(`<span class="sb-pill">DA <strong>${escapeHtml(da)}</strong></span>`);
  }
  if (sb.lighting) {
    metaPills.push(`<span class="sb-pill">Light <strong>${escapeHtml(sb.lighting)}</strong></span>`);
  }
  if (sb.camera) {
    metaPills.push(`<span class="sb-pill">Camera <strong>${escapeHtml(sb.camera)}</strong></span>`);
  }

  const panelsHtml = sb.panels
    .map((panel) => renderPanelArticleHtml(panel, sb.aspect))
    .join("\n");

  const hasBlocking = sb.panels.some((p) => p.frame.blocking !== false);
  const legendItems = [
    "<span>SOLID ARROW = UI / subject action</span>",
    "<span>HOLLOW ARROW / DASHED BOX = camera move</span>",
    ...(hasBlocking ? ["<span>TOP PLAN = overhead blocking (Katz)</span>"] : []),
    "<span>3-VALUE = studio / hardware / active UI</span>",
  ];

  return `<!doctype html>
<html lang="en" data-theme="${escapeHtml(sb.polarity)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="pine-artboard" content="${artboardWidth}x${artboardHeight}" data-label="${escapeHtml(sb.title)}">
<title>${escapeHtml(sb.title)} — Storyboard</title>
<style>${DEFAULT_CSS}</style>
${themeCss ? `<style>${themeCss}</style>` : ""}
</head>
<body data-theme="${escapeHtml(sb.polarity)}">
<main class="sb-sheet" style="--sb-cols: ${sb.columns}">
  <header class="sb-header">
    <div class="sb-header-left">
      ${markHtml}
      <div>
        <div class="sb-kicker">Pre-Production Shooting Board · Working Document</div>
        <h1 class="sb-title">${escapeHtml(sb.title)}</h1>
        ${sb.subtitle ? `<p class="sb-subtitle">${escapeHtml(sb.subtitle)}</p>` : ""}
      </div>
    </div>
    <div class="sb-meta-strip">${metaPills.join("")}</div>
  </header>

  <section class="sb-grid">
${panelsHtml}
  </section>

  <footer class="sb-footer">
    <div class="sb-legend">
      ${legendItems.join("\n      ")}
    </div>
    <span>Reference panel IDs (e.g. P01, P02) to adjust before render</span>
  </footer>
</main>
</body>
</html>
`;
}

export interface RenderedPanelFrame {
  id: string;
  filename: string;
  width: number;
  height: number;
  html: string;
}

/**
 * Renders one standalone HTML artboard per panel (`P01.html`, `P02.html`, ...)
 * sized uniformly across the strip so multi-artboard canvas viewers lay out
 * every panel cleanly side by side without hitting single-frame height caps.
 */
export function renderPanelFramesHtml(
  sb: NormalizedStoryboard,
  options: {
    themeCssPath?: string;
    brandMarkPath?: string;
    artboardWidth?: number;
    artboardHeight?: number;
  } = {},
): RenderedPanelFrame[] {
  const width = clampArtboardDimension(
    options.artboardWidth ?? panelFrameWidthForAspect(sb.aspect),
  );
  const uniformHeight = clampArtboardDimension(
    options.artboardHeight ??
      Math.max(...sb.panels.map((p) => estimatePanelFrameHeight(sb, p, width))),
  );
  const themeCss = options.themeCssPath
    ? inlineCssWithAbsoluteAssets(options.themeCssPath)
    : "";
  const markHtml = loadBrandMarkHtml(options.brandMarkPath || sb.brandMark);

  const da = [sb.direction, sb.look].filter(Boolean).join(" / ");
  const sharedMeta = [sb.aspect, da, sb.lighting, sb.camera].filter(Boolean).join(" · ");

  return sb.panels.map((panel, idx) => {
    const filename = panelFrameFilename(panel);
    const label = `${panel.id} — ${panel.beat}`;
    const legendItems = [
      "<span>SOLID = UI action</span>",
      "<span>HOLLOW / DASHED = camera</span>",
      ...(panel.frame.blocking !== false ? ["<span>TOP PLAN = Katz blocking</span>"] : []),
    ];
    const html = `<!doctype html>
<html lang="en" data-theme="${escapeHtml(sb.polarity)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="pine-artboard" content="${width}x${uniformHeight}" data-label="${escapeHtml(label)}">
<title>${escapeHtml(panel.id)} — ${escapeHtml(sb.title)}</title>
<style>${DEFAULT_CSS}</style>
${themeCss ? `<style>${themeCss}</style>` : ""}
</head>
<body class="sb-single" data-theme="${escapeHtml(sb.polarity)}">
<main class="sb-sheet">
  <header class="sb-header">
    <div class="sb-header-left">
      ${markHtml}
      <div>
        <div class="sb-kicker">Storyboard · Panel ${idx + 1} / ${sb.panels.length}</div>
        <h1 class="sb-title">${escapeHtml(sb.title)}</h1>
        ${sharedMeta ? `<p class="sb-subtitle">${escapeHtml(sharedMeta)}</p>` : ""}
      </div>
    </div>
    <div class="sb-meta-strip">
      <span class="sb-pill"><strong>${escapeHtml(panel.id)}</strong> · ${panel.duration.toFixed(1)}s</span>
    </div>
  </header>

  ${renderPanelArticleHtml(panel, sb.aspect)}

  <footer class="sb-footer">
    <div class="sb-legend">
      ${legendItems.join("\n      ")}
    </div>
    <span>${sb.totalDuration.toFixed(1)}s · ${sb.fps}fps</span>
  </footer>
</main>
</body>
</html>
`;
    return { id: panel.id, filename, width, height: uniformHeight, html };
  });
}

/** Builds a starter storyboard.json object from a device-reel brief.json. */
export function initStoryboardFromBrief(brief: unknown): Record<string, unknown> {
  if (!isObject(brief)) {
    throw new UsageError("brief.json: expected a JSON object");
  }
  const title = nonEmptyString(brief.title) ?? "Untitled film";
  const story = Array.isArray(brief.story) ? brief.story : [];
  if (story.length === 0) {
    throw new UsageError("brief.json: expected a non-empty story array");
  }
  const totalSec =
    typeof brief.duration_seconds === "number" && brief.duration_seconds > 0
      ? brief.duration_seconds
      : story.length * 3;
  const delivery = isObject(brief.delivery) ? brief.delivery : {};
  const fps = typeof delivery.fps === "number" && delivery.fps > 0 ? Math.round(delivery.fps) : 60;
  const soundEnabled = delivery.sound === true;
  const perBeat = Number((totalSec / story.length).toFixed(2));

  const panels = story.map((entry, idx) => {
    const item = isObject(entry) ? entry : {};
    const beat = nonEmptyString(item.beat) ?? `Beat ${idx + 1}`;
    const action = nonEmptyString(item.action) ?? beat;
    const device = nonEmptyString(item.device) ?? "laptop";
    return {
      id: `P${String(idx + 1).padStart(2, "0")}`,
      shot: beat.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `shot-${idx + 1}`,
      beat,
      duration: perBeat,
      shotSize: idx === 0 ? "MCU" : "CU",
      mode: "3d",
      device,
      cameraMove: idx === 0 ? "Static" : idx === story.length - 1 ? "Slow dolly-in" : "8 deg arc right",
      action,
      audio: soundEnabled ? "SFX: felt tap" : "Silent",
      transition: idx === story.length - 1 ? "fade 0.3s" : "cut",
    };
  });

  const look = nonEmptyString(brief.look) ?? "";
  const lighting =
    typeof brief.lighting === "string"
      ? brief.lighting
      : isObject(brief.lighting) && typeof brief.lighting.profile === "string"
        ? brief.lighting.profile
        : "";
  const camera = nonEmptyString(brief.camera) ?? "";

  return {
    title,
    subtitle: "Generated from brief.json — refine panels before capture",
    aspect: "16:9",
    fps,
    look,
    polarity: /paper|alabaster|light/i.test(look) ? "light" : "dark",
    lighting,
    camera,
    panels,
  };
}

function findChromeBinary(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean) as string[];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function isValidPngFile(pngPath: string): boolean {
  return (
    existsSync(pngPath) &&
    statSync(pngPath).size > 100 &&
    readFileSync(pngPath)
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  );
}

/**
 * Measures exact rendered CSS heights (at a compact 200px initial viewport height
 * so `min-height: 100vh` never inflates the reading) and optionally captures a
 * full-height 2x PNG of the full sheet in a single headless Chrome CDP session.
 */
async function measureAndRasterizeViaCdp(
  chrome: string,
  opts: {
    sheet?: { htmlPath: string; width: number; pngPath?: string };
    panels?: Array<{ htmlPath: string; width: number }>;
  },
): Promise<{ sheetHeight?: number; panelHeights: number[] }> {
  const profileDir = mkdtempSync(join(tmpdir(), "reel-storyboard-cdp-"));
  const proc = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-background-networking",
      "--disable-breakpad",
      "--disable-crash-reporter",
      "--disable-sync",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let ws: WebSocket | undefined;
  try {
    let stderr = "";
    const browserWsUrl = await new Promise<string>((res, rej) => {
      const timer = setTimeout(
        () => rej(new Error(`timed out starting headless Chrome: ${stderr.trim()}`)),
        15_000,
      );
      proc.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (match) {
          clearTimeout(timer);
          res(match[1]);
        }
      });
      proc.once("error", (err) => {
        clearTimeout(timer);
        rej(err);
      });
      proc.once("exit", (code) => {
        clearTimeout(timer);
        rej(new Error(`Chrome exited (${code}): ${stderr.trim()}`));
      });
    });

    const port = new URL(browserWsUrl).port;
    const targetsResp = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!targetsResp.ok) throw new Error(`CDP target list failed (${targetsResp.status})`);
    const targets = (await targetsResp.json()) as Array<{
      type: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("no page target found in headless Chrome");
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise<void>((res, rej) => {
      const timer = setTimeout(() => rej(new Error("CDP WebSocket open timeout")), 10_000);
      ws!.onopen = () => {
        clearTimeout(timer);
        res();
      };
      ws!.onerror = (ev) => {
        clearTimeout(timer);
        rej(new Error(`CDP WebSocket error: ${String(ev)}`));
      };
    });

    let nextId = 1;
    const pending = new Map<
      number,
      { res: (value: Record<string, unknown>) => void; rej: (err: Error) => void }
    >();
    const listeners = new Set<(msg: Record<string, unknown>) => void>();

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (isObject(msg.error)) {
          entry.rej(new Error(String(msg.error.message ?? "CDP error")));
        } else {
          entry.res((isObject(msg.result) ? msg.result : {}) as Record<string, unknown>);
        }
      } else if (typeof msg.method === "string") {
        for (const fn of listeners) fn(msg);
      }
    };

    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((res, rej) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`CDP ${method} timed out`));
        }, 20_000);
        pending.set(id, {
          res: (val) => {
            clearTimeout(timer);
            res(val);
          },
          rej: (err) => {
            clearTimeout(timer);
            rej(err);
          },
        });
        ws!.send(JSON.stringify({ id, method, params }));
      });

    const measurePageHeight = async (filePath: string, width: number): Promise<number> => {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 200,
        deviceScaleFactor: 2,
        mobile: false,
      });
      const loadDone = new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error("Page.loadEventFired timeout")), 15_000);
        const onMsg = (msg: Record<string, unknown>) => {
          if (msg.method === "Page.loadEventFired") {
            clearTimeout(timer);
            listeners.delete(onMsg);
            res();
          }
        };
        listeners.add(onMsg);
      });
      await send("Page.navigate", { url: pathToFileURL(resolve(filePath)).href });
      await loadDone;
      const evalRes = await send("Runtime.evaluate", {
        expression: `(async () => {
          if (document.fonts && document.fonts.ready) await document.fonts.ready;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return Math.ceil(Math.max(
            document.documentElement.scrollHeight,
            document.body ? document.body.scrollHeight : 0,
          ));
        })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      const rawHeight = isObject(evalRes.result) ? Number(evalRes.result.value) : NaN;
      if (!Number.isFinite(rawHeight) || rawHeight < 200) {
        throw new Error(`unexpected measured storyboard height: ${String(rawHeight)}`);
      }
      return Math.ceil(rawHeight);
    };

    await send("Page.enable");

    let sheetHeight: number | undefined;
    if (opts.sheet) {
      sheetHeight = await measurePageHeight(opts.sheet.htmlPath, opts.sheet.width);
      if (opts.sheet.pngPath) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: opts.sheet.width,
          height: sheetHeight,
          deviceScaleFactor: 2,
          mobile: false,
        });
        await send("Runtime.evaluate", {
          expression: "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
          awaitPromise: true,
        });
        const shot = await send("Page.captureScreenshot", {
          format: "png",
          fromSurface: true,
          captureBeyondViewport: true,
        });
        if (typeof shot.data !== "string" || shot.data.length < 100) {
          throw new Error("Chrome returned empty PNG data");
        }
        mkdirSync(dirname(resolve(opts.sheet.pngPath)), { recursive: true });
        writeFileSync(opts.sheet.pngPath, Buffer.from(shot.data, "base64"));
        if (!isValidPngFile(opts.sheet.pngPath)) {
          throw new Error("captured PNG failed header validation");
        }
      }
    }

    const panelHeights: number[] = [];
    for (const panel of opts.panels ?? []) {
      panelHeights.push(await measurePageHeight(panel.htmlPath, panel.width));
    }

    return { sheetHeight, panelHeights };
  } finally {
    try {
      ws?.close();
    } catch {
      // Ignore close errors during teardown.
    }
    try {
      proc.kill("SIGKILL");
    } catch {
      // Process already exited.
    }
    rmSync(profileDir, { recursive: true, force: true });
  }
}

async function rasterizeAndMeasure(
  sb: NormalizedStoryboard,
  opts: {
    sheetHtmlPath: string;
    pngPath?: string;
    panelFiles?: Array<{ htmlPath: string; width: number }>;
  },
): Promise<{ sheetWidth: number; sheetHeight?: number; panelHeights: number[] }> {
  const chrome = findChromeBinary();
  const sheetWidth = artboardWidthForStoryboard(sb);
  if (!chrome) {
    if (opts.pngPath) {
      throw new ReelError(
        "cannot rasterize --png: no Chrome/Chromium binary found (set CHROME_PATH or inspect the HTML output)",
      );
    }
    return { sheetWidth, panelHeights: [] };
  }
  const fallbackHeight = estimateStoryboardHeight(sb, sheetWidth);

  if (typeof globalThis.WebSocket === "function") {
    try {
      const measured = await measureAndRasterizeViaCdp(chrome, {
        sheet: opts.pngPath
          ? { htmlPath: opts.sheetHtmlPath, width: sheetWidth, pngPath: opts.pngPath }
          : undefined,
        panels: opts.panelFiles,
      });
      return {
        sheetWidth,
        sheetHeight: measured.sheetHeight,
        panelHeights: measured.panelHeights,
      };
    } catch {
      if (!opts.pngPath) {
        return { sheetWidth, panelHeights: [] };
      }
      // Fall back to Chrome's CLI --screenshot using our text-aware height estimate.
    }
  }

  if (!opts.pngPath) {
    return { sheetWidth, panelHeights: [] };
  }

  const profileDir = mkdtempSync(join(tmpdir(), "reel-storyboard-chrome-"));
  try {
    mkdirSync(dirname(resolve(opts.pngPath)), { recursive: true });
    const res = spawnSync(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-background-networking",
        "--disable-breakpad",
        "--disable-crash-reporter",
        "--disable-sync",
        "--disable-extensions",
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        `--user-data-dir=${profileDir}`,
        `--window-size=${sheetWidth},${fallbackHeight}`,
        "--force-device-scale-factor=2",
        "--virtual-time-budget=1500",
        `--screenshot=${resolve(opts.pngPath)}`,
        pathToFileURL(resolve(opts.sheetHtmlPath)).href,
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    // macOS Chrome --headless=new occasionally hits its teardown watchdog after
    // flushing the complete PNG to disk. Accept only when a valid PNG was written.
    if (!isValidPngFile(opts.pngPath)) {
      throw new ReelError(`Chrome screenshot failed: ${res.stderr.trim() || `exit ${res.status}`}`);
    }
    return { sheetWidth, sheetHeight: fallbackHeight, panelHeights: [] };
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  await main(
    {
      name: "reel-storyboard",
      help: HELP,
      options: {
        out: { type: "string" },
        png: { type: "string" },
        "panels-dir": { type: "string" },
        "theme-css": { type: "string" },
        "brand-mark": { type: "string" },
        polarity: { type: "string" },
        columns: { type: "string" },
        check: { type: "boolean" },
        "init-from": { type: "string" },
      },
    },
    async (values, positionals) => {
      if (positionals.length > 1) {
        throw new UsageError("expected at most one storyboard.json path");
      }

      const initBrief = text(values, "init-from");
      const inputPath = positionals[0] ?? "storyboard.json";

      if (initBrief) {
        const brief = readJson(initBrief);
        const starter = initStoryboardFromBrief(brief);
        const target = positionals[0] ?? "storyboard.json";
        mkdirSync(dirname(resolve(target)), { recursive: true });
        writeFileSync(target, `${JSON.stringify(starter, null, 2)}\n`, "utf8");
        console.log(`wrote ${target} (${(starter.panels as unknown[]).length} panels)`);
        if (values.check && !values.out && !values.png && !values["panels-dir"]) return;
      }

      const raw = readJson(inputPath);
      const colsRaw = text(values, "columns");
      const columns = colsRaw !== undefined ? wholeNumber("--columns", colsRaw, 1) : undefined;
      if (columns !== undefined && columns > 4) {
        throw new UsageError(`--columns: expected 1..4, got ${columns}`);
      }

      const polarity = text(values, "polarity");
      const brandMark = text(values, "brand-mark");
      const themeCss = text(values, "theme-css");
      if (themeCss && !existsSync(themeCss)) {
        throw new UsageError(`--theme-css: file not found: ${themeCss}`);
      }
      if (brandMark && !existsSync(brandMark)) {
        throw new UsageError(`--brand-mark: file not found: ${brandMark}`);
      }

      const { storyboard, problems } = validateStoryboard(raw, {
        polarity,
        columns,
        brandMark,
      });

      if (problems.length > 0 || !storyboard) {
        for (const problem of problems) console.error(problem);
        throw new ReelError(`${problems.length} storyboard validation error(s)`);
      }

      if (values.check) {
        console.log(
          `ok: ${storyboard.panels.length} panels, ${storyboard.totalDuration.toFixed(1)}s (${storyboard.totalFrames}f @ ${storyboard.fps}fps)`,
        );
        return;
      }

      const outHtml =
        text(values, "out") ?? join(dirname(resolve(inputPath)), "storyboard.html");
      const resolvedMark =
        brandMark ??
        (storyboard.brandMark
          ? isAbsolute(storyboard.brandMark)
            ? storyboard.brandMark
            : resolve(dirname(resolve(inputPath)), storyboard.brandMark)
          : undefined);

      const html = renderStoryboardHtml(storyboard, {
        themeCssPath: themeCss,
        brandMarkPath: resolvedMark,
      });

      mkdirSync(dirname(resolve(outHtml)), { recursive: true });
      writeFileSync(outHtml, html, "utf8");

      const panelsDir = text(values, "panels-dir");
      const writtenPanels: Array<{ path: string; filename: string; width: number; html: string }> =
        [];
      if (panelsDir) {
        mkdirSync(resolve(panelsDir), { recursive: true });
        const frames = renderPanelFramesHtml(storyboard, {
          themeCssPath: themeCss,
          brandMarkPath: resolvedMark,
        });
        for (const frame of frames) {
          const panelPath = join(resolve(panelsDir), frame.filename);
          writeFileSync(panelPath, frame.html, "utf8");
          writtenPanels.push({
            path: panelPath,
            filename: frame.filename,
            width: frame.width,
            html: frame.html,
          });
        }
      }

      const outPng = text(values, "png");
      if (outPng || writtenPanels.length > 0) {
        const measured = await rasterizeAndMeasure(storyboard, {
          sheetHtmlPath: outHtml,
          pngPath: outPng,
          panelFiles: writtenPanels.map((p) => ({ htmlPath: p.path, width: p.width })),
        });
        // Add a modest vertical margin (+24px) for sandboxed viewers using system fallback fonts.
        if (measured.sheetHeight !== undefined) {
          const updatedHtml = updateArtboardMeta(
            html,
            measured.sheetWidth,
            measured.sheetHeight + 24,
          );
          if (updatedHtml !== html) {
            writeFileSync(outHtml, updatedHtml, "utf8");
          }
        }
        if (measured.panelHeights.length === writtenPanels.length && writtenPanels.length > 0) {
          const uniformHeight = Math.max(...measured.panelHeights) + 24;
          for (const panel of writtenPanels) {
            const updatedPanel = updateArtboardMeta(panel.html, panel.width, uniformHeight);
            if (updatedPanel !== panel.html) {
              writeFileSync(panel.path, updatedPanel, "utf8");
            }
          }
        }
      }

      const panelSummary =
        writtenPanels.length > 0
          ? ` and ${writtenPanels.length} panel frames in ${panelsDir} (${writtenPanels.map((p) => p.filename).join(", ")})`
          : "";
      console.log(
        `wrote ${outHtml}${outPng ? ` and ${outPng}` : ""}${panelSummary} (${storyboard.panels.length} panels, ${storyboard.totalDuration.toFixed(1)}s @ ${storyboard.fps}fps)`,
      );
    },
  );
}
