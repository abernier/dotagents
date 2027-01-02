#!/usr/bin/env node
/**
 * xray-artboard: generate deterministic Mobile + Desktop HTML artboards with
 * ui-mockup X-Ray diff overlays (New vs Modified; unframed = unchanged) and
 * validate DOM verification gate reports.
 *
 * Subcommands:
 *   xray-artboard snapshot --spec <file|-> --out-dir <dir> [--chrome <path>] [--no-gate]
 *   xray-artboard snapshot --url <url> --out-dir <dir> [--name <slug>] [--label <title>] [--mobile WxH] [--desktop WxH] [--wait-selector <css>] [--settle-ms <n>] [--chrome <path>] [--no-gate]
 *   xray-artboard render --spec <file|-> [--out-dir <dir>] [--no-check-assets] [--allow-empty-zones]
 *   xray-artboard check-gate <report.json|->
 *   xray-artboard --help
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export type ZoneKind = "new" | "modified";
export type NotePosition =
  "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface XRayZone {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: ZoneKind;
  note?: string;
  notePosition?: NotePosition;
}

export interface FrameSpec {
  label?: string;
  image: string;
  width: number;
  height: number;
  zones?: XRayZone[];
}

export interface ArtboardSpec {
  file: string;
  label: string;
  title: string;
  subtitle?: string;
  badge?: string;
  canvas?: { width: number; height: number };
  mobile: FrameSpec;
  desktop: FrameSpec;
}

export interface BatchSpec {
  screens: ArtboardSpec[];
}

export interface DomGateEntry {
  view: string;
  viewport: string;
  pageErrors: number;
  scrollWidth: number;
  innerWidth: number;
  overflowCount: number;
  stuckSkeletons: number;
  rootTextLength: number;
}

export const LAYOUT = {
  defaultCanvasWidth: 1700,
  defaultCanvasHeight: 960,
  headerHeight: 68,
  stagePadTop: 14,
  stagePadBottom: 20,
  stagePadX: 36,
  frameGap: 36,
  frameLabelHeight: 14,
  frameLabelGap: 8,
  zoneTolerancePx: 4,
} as const;

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function validateZone(
  zone: XRayZone,
  frame: FrameSpec,
  frameName: string,
  index: number,
  screenFile: string,
): string[] {
  const errors: string[] = [];
  const prefix = `${screenFile} (${frameName} zone #${index + 1})`;
  if (zone.kind !== "new" && zone.kind !== "modified") {
    errors.push(`${prefix}: kind must be "new" or "modified"`);
  }
  if (!Number.isFinite(zone.x) || !Number.isFinite(zone.y)) {
    errors.push(`${prefix}: x and y must be finite numbers`);
  }
  if (
    !Number.isFinite(zone.w) ||
    zone.w <= 0 ||
    !Number.isFinite(zone.h) ||
    zone.h <= 0
  ) {
    errors.push(`${prefix}: w and h must be positive numbers`);
  }
  const tol = LAYOUT.zoneTolerancePx;
  if (zone.x < -tol || zone.y < -tol) {
    errors.push(`${prefix}: top-left (${zone.x}, ${zone.y}) is outside frame`);
  }
  if (zone.x + zone.w > frame.width + tol) {
    errors.push(
      `${prefix}: right edge ${zone.x + zone.w} exceeds frame width ${frame.width}`,
    );
  }
  if (zone.y + zone.h > frame.height + tol) {
    errors.push(
      `${prefix}: bottom edge ${zone.y + zone.h} exceeds frame height ${frame.height}`,
    );
  }
  return errors;
}

export interface ValidateArtboardOptions {
  /** Reject frames whose `zones` array is missing or empty (enabled by default in `xray-artboard render`). */
  requireZones?: boolean;
}

export function validateArtboardSpec(
  spec: ArtboardSpec,
  opts: ValidateArtboardOptions = {},
): string[] {
  const errors: string[] = [];
  const screenFile = spec.file || "<unnamed>";

  if (!spec.file || !spec.file.endsWith(".html")) {
    errors.push(`${screenFile}: "file" must end with .html`);
  }
  if (!spec.label?.trim()) {
    errors.push(`${screenFile}: "label" is required`);
  }
  if (!spec.title?.trim()) {
    errors.push(`${screenFile}: "title" is required`);
  }

  const canvasWidth = spec.canvas?.width ?? LAYOUT.defaultCanvasWidth;
  const canvasHeight = spec.canvas?.height ?? LAYOUT.defaultCanvasHeight;

  for (const [name, frame] of [
    ["mobile", spec.mobile],
    ["desktop", spec.desktop],
  ] as const) {
    if (!frame) {
      errors.push(`${screenFile}: missing "${name}" frame`);
      continue;
    }
    if (!frame.image?.trim()) {
      errors.push(`${screenFile} (${name}): "image" is required`);
    }
    if (!Number.isFinite(frame.width) || frame.width <= 0) {
      errors.push(`${screenFile} (${name}): "width" must be positive`);
    }
    if (!Number.isFinite(frame.height) || frame.height <= 0) {
      errors.push(`${screenFile} (${name}): "height" must be positive`);
    }
    if (opts.requireZones && (!frame.zones || frame.zones.length === 0)) {
      errors.push(
        `${screenFile} (${name}): at least one X-Ray zone is required (pass --allow-empty-zones to bypass)`,
      );
    }
    for (const [idx, zone] of (frame.zones ?? []).entries()) {
      errors.push(...validateZone(zone, frame, name, idx, screenFile));
    }
  }

  if (spec.mobile && spec.desktop) {
    const requiredWidth =
      LAYOUT.stagePadX * 2 +
      spec.mobile.width +
      LAYOUT.frameGap +
      spec.desktop.width;
    const requiredHeight =
      LAYOUT.headerHeight +
      LAYOUT.stagePadTop +
      LAYOUT.stagePadBottom +
      LAYOUT.frameLabelHeight +
      LAYOUT.frameLabelGap +
      Math.max(spec.mobile.height, spec.desktop.height);

    if (requiredWidth > canvasWidth) {
      errors.push(
        `${screenFile}: horizontal content ${requiredWidth}px exceeds canvas width ${canvasWidth}px`,
      );
    }
    if (requiredHeight > canvasHeight) {
      errors.push(
        `${screenFile}: vertical content ${requiredHeight}px exceeds canvas height ${canvasHeight}px`,
      );
    }
  }

  return errors;
}

function renderNoteHtml(zone: XRayZone): string {
  if (!zone.note?.trim()) return "";
  const pos = zone.notePosition ?? (zone.y >= 24 ? "top-left" : "bottom-left");
  return `<span class="xr-note xr-note--${pos}">${escapeHtml(zone.note)}</span>`;
}

function renderZonesHtml(zones: XRayZone[] = []): string {
  return zones
    .map((zone) => {
      const style = `left:${zone.x}px;top:${zone.y}px;width:${zone.w}px;height:${zone.h}px;`;
      return [
        `<div class="xr-zone xr-zone--${zone.kind}" style="${style}">`,
        `  <span class="xr-c xr-c--tl"></span>`,
        `  <span class="xr-c xr-c--tr"></span>`,
        `  <span class="xr-c xr-c--bl"></span>`,
        `  <span class="xr-c xr-c--br"></span>`,
        `  ${renderNoteHtml(zone)}`,
        `</div>`,
      ].join("\n");
    })
    .join("\n");
}

function renderFrameHtml(frame: FrameSpec, defaultLabel: string): string {
  const label =
    frame.label ?? `${defaultLabel} · ${frame.width}×${frame.height}`;
  const zones = renderZonesHtml(frame.zones);
  return [
    `<section class="frame-col">`,
    `  <div class="frame-label">${escapeHtml(label)}</div>`,
    `  <div class="shot" style="width:${frame.width}px;height:${frame.height}px;">`,
    `    <img src="${escapeHtml(frame.image)}" alt="${escapeHtml(label)}" width="${frame.width}" height="${frame.height}" />`,
    `    <div class="xr-layer" aria-hidden="true">`,
    zones,
    `    </div>`,
    `  </div>`,
    `</section>`,
  ].join("\n");
}

export function renderArtboardHtml(spec: ArtboardSpec): string {
  const errors = validateArtboardSpec(spec);
  if (errors.length > 0) {
    throw new Error(`Invalid artboard spec:\n- ${errors.join("\n- ")}`);
  }

  const canvasWidth = spec.canvas?.width ?? LAYOUT.defaultCanvasWidth;
  const canvasHeight = spec.canvas?.height ?? LAYOUT.defaultCanvasHeight;
  const badgeHtml = spec.badge
    ? `<span class="badge">${escapeHtml(spec.badge)}</span>`
    : "";
  const subtitleHtml = spec.subtitle
    ? `<p class="subtitle">${escapeHtml(spec.subtitle)}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${canvasWidth}, initial-scale=1" />
<meta name="pine-artboard" content="${canvasWidth}x${canvasHeight}" data-label="${escapeHtml(spec.label)}" />
<title>${escapeHtml(spec.title)}</title>
<style>
  :root {
    --canvas-bg: #0b0c10;
    --surface-border: rgba(255, 255, 255, 0.1);
    --text-primary: #f4f4f6;
    --text-muted: #98a0b3;
    --xr-new: #ff3b8d;
    --xr-new-tint: rgba(255, 59, 141, 0.08);
    --xr-new-dash: rgba(255, 59, 141, 0.58);
    --xr-mod: rgba(129, 140, 248, 0.72);
    --xr-mod-tint: rgba(129, 140, 248, 0.05);
    --xr-mod-dash: rgba(129, 140, 248, 0.28);
    --mono: ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: ${canvasWidth}px;
    height: ${canvasHeight}px;
    overflow: hidden;
    background: var(--canvas-bg);
    color: var(--text-primary);
    font-family: var(--sans);
    -webkit-font-smoothing: antialiased;
  }

  .artboard {
    width: ${canvasWidth}px;
    height: ${canvasHeight}px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .header {
    height: ${LAYOUT.headerHeight}px;
    padding: 0 ${LAYOUT.stagePadX}px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    border-bottom: 1px solid var(--surface-border);
    flex-shrink: 0;
  }

  .heading {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .badge {
    font-family: var(--mono);
    font-size: 11px;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    border: 1px solid var(--surface-border);
    padding: 2px 7px;
  }

  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .subtitle {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .controls {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-shrink: 0;
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-muted);
  }

  .legend {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .swatch {
    width: 10px;
    height: 10px;
    border: 1.5px solid currentColor;
  }

  .swatch--new { color: var(--xr-new); background: var(--xr-new-tint); }
  .swatch--mod { color: var(--xr-mod); background: var(--xr-mod-tint); }

  .xray-toggle {
    font-family: var(--mono);
    font-size: 11px;
    letter-spacing: 0.04em;
    color: var(--text-primary);
    background: transparent;
    border: 1px solid rgba(255, 255, 255, 0.22);
    padding: 5px 10px;
    cursor: pointer;
  }

  .xray-toggle[aria-pressed="false"] {
    color: var(--text-muted);
    border-color: var(--surface-border);
  }

  .stage {
    flex: 1;
    padding: ${LAYOUT.stagePadTop}px ${LAYOUT.stagePadX}px ${LAYOUT.stagePadBottom}px;
    display: flex;
    align-items: flex-start;
    gap: ${LAYOUT.frameGap}px;
    overflow: hidden;
  }

  .frame-col {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
  }

  .frame-label {
    height: ${LAYOUT.frameLabelHeight}px;
    line-height: ${LAYOUT.frameLabelHeight}px;
    margin-bottom: ${LAYOUT.frameLabelGap}px;
    font-family: var(--mono);
    font-size: 11px;
    letter-spacing: 0.03em;
    color: var(--text-muted);
  }

  .shot {
    position: relative;
    overflow: hidden;
    border: 1px solid var(--surface-border);
    background: #000;
  }

  .shot img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: fill;
  }

  .xr-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  body.xray-off .xr-layer {
    display: none;
  }

  .xr-zone {
    position: absolute;
    border-radius: 0;
  }

  .xr-zone--new {
    border: 1px dashed var(--xr-new-dash);
    background: var(--xr-new-tint);
    --c: var(--xr-new);
  }

  .xr-zone--modified {
    border: 1px dashed var(--xr-mod-dash);
    background: var(--xr-mod-tint);
    --c: var(--xr-mod);
  }

  .xr-c {
    position: absolute;
    width: 9px;
    height: 9px;
    border-color: var(--c);
    border-style: solid;
    border-width: 0;
  }

  .xr-c--tl { top: -1px; left: -1px; border-top-width: 2px; border-left-width: 2px; }
  .xr-c--tr { top: -1px; right: -1px; border-top-width: 2px; border-right-width: 2px; }
  .xr-c--bl { bottom: -1px; left: -1px; border-bottom-width: 2px; border-left-width: 2px; }
  .xr-c--br { bottom: -1px; right: -1px; border-bottom-width: 2px; border-right-width: 2px; }

  .xr-note {
    position: absolute;
    font-family: var(--mono);
    font-size: 10px;
    line-height: 1;
    padding: 3px 5px;
    white-space: nowrap;
    background: rgba(11, 12, 16, 0.92);
    border: 1px solid var(--c);
    color: var(--c);
  }

  .xr-note--top-left { bottom: calc(100% + 4px); left: -1px; }
  .xr-note--top-right { bottom: calc(100% + 4px); right: -1px; }
  .xr-note--bottom-left { top: calc(100% + 4px); left: -1px; }
  .xr-note--bottom-right { top: calc(100% + 4px); right: -1px; }
</style>
</head>
<body>
  <main class="artboard">
    <header class="header">
      <div class="heading">
        <div class="title-row">
          ${badgeHtml}
          <h1>${escapeHtml(spec.title)}</h1>
        </div>
        ${subtitleHtml}
      </div>
      <div class="controls">
        <div class="legend">
          <span class="legend-item"><span class="swatch swatch--new"></span>New</span>
          <span class="legend-item"><span class="swatch swatch--mod"></span>Modified</span>
          <span class="legend-item">Unframed = unchanged</span>
        </div>
        <button id="xray-toggle" class="xray-toggle" type="button" aria-pressed="true">X-Ray: ON</button>
      </div>
    </header>
    <div class="stage">
      ${renderFrameHtml(spec.mobile, "Mobile")}
      ${renderFrameHtml(spec.desktop, "Desktop")}
    </div>
  </main>
  <script>
    const btn = document.getElementById("xray-toggle");
    btn.addEventListener("click", () => {
      const off = document.body.classList.toggle("xray-off");
      btn.setAttribute("aria-pressed", String(!off));
      btn.textContent = off ? "X-Ray: OFF" : "X-Ray: ON";
    });
  </script>
</body>
</html>
`;
}

export function validateDomGateReport(entries: DomGateEntry[]): string[] {
  if (!Array.isArray(entries) || entries.length === 0) {
    return ["DOM gate report must be a non-empty JSON array"];
  }
  const failures: string[] = [];
  for (const entry of entries) {
    const id = `${entry.view} [${entry.viewport}]`;
    if (entry.pageErrors > 0) {
      failures.push(`${id}: ${entry.pageErrors} uncaught page error(s)`);
    }
    if (entry.scrollWidth > entry.innerWidth) {
      failures.push(
        `${id}: horizontal overflow scrollWidth=${entry.scrollWidth} > innerWidth=${entry.innerWidth}`,
      );
    }
    if (entry.overflowCount > 0) {
      failures.push(
        `${id}: ${entry.overflowCount} visible unclipped element(s) exceed viewport right edge`,
      );
    }
    if (entry.stuckSkeletons > 0) {
      failures.push(`${id}: ${entry.stuckSkeletons} stuck loading skeleton(s)`);
    }
    if (entry.rootTextLength <= 0) {
      failures.push(`${id}: empty rendered root`);
    }
  }
  return failures;
}

function readJsonInput(source: string): unknown {
  const raw =
    source === "-"
      ? fs.readFileSync(0, "utf8")
      : fs.readFileSync(source, "utf8");
  return JSON.parse(raw);
}

function normalizeSpecs(raw: unknown): ArtboardSpec[] {
  if (Array.isArray(raw)) return raw as ArtboardSpec[];
  if (raw && typeof raw === "object") {
    if ("screens" in raw && Array.isArray((raw as BatchSpec).screens)) {
      return (raw as BatchSpec).screens;
    }
    if ("file" in raw) return [raw as ArtboardSpec];
  }
  throw new Error(
    "Spec must be an artboard object, an array of artboards, or { screens: [...] }",
  );
}

function usage(): string {
  return [
    "Usage:",
    "  xray-artboard snapshot --spec <file|-> --out-dir <dir> [--chrome <path>] [--no-gate]",
    "  xray-artboard snapshot --url <http://127.0.0.1:...> --out-dir <dir> [--name <slug>] [--label <title>] [--mobile WxH] [--desktop WxH] [--wait-selector <css>] [--settle-ms <n>] [--chrome <path>] [--no-gate]",
    "  xray-artboard render --spec <file|-> [--out-dir <dir>] [--no-check-assets] [--allow-empty-zones]",
    "  xray-artboard check-gate <report.json|->",
  ].join("\n");
}

export function runCli(argv: string[]): number {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  if (command === "render") {
    const { values } = parseArgs({
      args: rest,
      options: {
        spec: { type: "string" },
        "out-dir": { type: "string", default: "." },
        "no-check-assets": { type: "boolean", default: false },
        "allow-empty-zones": { type: "boolean", default: false },
      },
      strict: true,
    });
    if (!values.spec) {
      process.stderr.write("xray-artboard render: --spec is required\n");
      return 2;
    }

    const outDir = path.resolve(values["out-dir"] ?? ".");
    const specs = normalizeSpecs(readJsonInput(values.spec));
    const checkAssets = !values["no-check-assets"];
    const requireZones = !values["allow-empty-zones"];

    const allErrors: string[] = [];
    for (const spec of specs) {
      allErrors.push(...validateArtboardSpec(spec, { requireZones }));
      if (checkAssets) {
        for (const frame of [spec.mobile, spec.desktop]) {
          if (!frame?.image) continue;
          const imgPath = path.resolve(outDir, frame.image);
          if (!fs.existsSync(imgPath)) {
            allErrors.push(`${spec.file}: missing image asset ${imgPath}`);
          }
        }
      }
    }
    if (allErrors.length > 0) {
      process.stderr.write(`Validation failed:\n- ${allErrors.join("\n- ")}\n`);
      return 1;
    }

    fs.mkdirSync(outDir, { recursive: true });
    const files: string[] = [];
    for (const spec of specs) {
      const outPath = path.join(outDir, spec.file);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, renderArtboardHtml(spec), "utf8");
      files.push(outPath);
    }

    process.stdout.write(
      `${JSON.stringify({ count: files.length, files }, null, 2)}\n`,
    );
    return 0;
  }

  if (command === "check-gate") {
    const target = rest[0];
    if (!target) {
      process.stderr.write(
        "xray-artboard check-gate: <report.json|-> is required\n",
      );
      return 2;
    }
    const entries = readJsonInput(target) as DomGateEntry[];
    const failures = validateDomGateReport(entries);
    if (failures.length > 0) {
      process.stderr.write(`DOM gate failed:\n- ${failures.join("\n- ")}\n`);
      return 1;
    }
    process.stdout.write(
      `DOM gate passed (${entries.length}/${entries.length})\n`,
    );
    return 0;
  }

  process.stderr.write(`Unknown command: ${command}\n${usage()}\n`);
  return 2;
}

export async function runCliAsync(argv: string[]): Promise<number> {
  if (argv[0] === "snapshot") {
    const { runSnapshotCli } = await import("./live-snapshot.mts");
    return runSnapshotCli(argv.slice(1));
  }
  return runCli(argv);
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) ===
    fs.realpathSync(fileURLToPath(import.meta.url))
) {
  runCliAsync(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(
        `xray-artboard: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exitCode = 1;
    });
}
