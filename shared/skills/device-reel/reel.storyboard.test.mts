// Tests for reel-storyboard: schema validation, brief bootstrapping,
// 3-value SVG + Mark Simon arrows + Katz blocking inset HTML generation,
// external theme CSS inlining, and headless Chrome PNG rasterization.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  artboardWidthForStoryboard,
  estimateStoryboardHeight,
  formatTimecode,
  inferCameraArrows,
  inferDeviceType,
  initStoryboardFromBrief,
  panelFrameFilename,
  renderPanelFramesHtml,
  updateArtboardMeta,
  validateStoryboard,
} from "./reel.storyboard.mts";
import { command, scratchDirectory } from "./reel.support.mts";

const skill = dirname(fileURLToPath(import.meta.url));
const exampleBoard = join(skill, "storyboard.example.json");
const exampleBrief = join(skill, "brief.example.json");

test("validateStoryboard checks the shipped storyboard.example.json and computes timecodes", () => {
  const raw = JSON.parse(readFileSync(exampleBoard, "utf8"));
  const { storyboard, problems } = validateStoryboard(raw);
  assert.deepEqual(problems, []);
  assert.ok(storyboard);
  assert.equal(storyboard.panels.length, 3);
  assert.equal(storyboard.fps, 60);
  assert.equal(storyboard.totalDuration, 8.0);
  assert.equal(storyboard.totalFrames, 480);
  assert.equal(formatTimecode(storyboard.panels[1].startSec), "0:02.4");
  assert.equal(formatTimecode(storyboard.panels[1].endSec), "0:05.4");
  assert.equal(storyboard.panels[0].deviceType, "laptop");
});

test("inferDeviceType and inferCameraArrows classify common film descriptors", () => {
  assert.equal(inferDeviceType("iphone-17-pro", "3d"), "phone");
  assert.equal(inferDeviceType("ipad-pro-13-m4", "3d"), "tablet");
  assert.equal(inferDeviceType("apple-studio-display", "3d"), "desktop");
  assert.equal(inferDeviceType("macbook-pro-16", "3d"), "laptop");
  assert.equal(inferDeviceType("macbook-pro-16", "2d"), "2d");

  assert.deepEqual(inferCameraArrows("Static"), [{ kind: "static" }]);
  assert.deepEqual(inferCameraArrows("Slow dolly-in"), [{ kind: "dolly-in" }]);
  assert.deepEqual(inferCameraArrows("12 deg arc left"), [{ kind: "arc-left" }]);
  assert.deepEqual(inferCameraArrows("Pan right + rack focus"), [
    { kind: "pan-right" },
    { kind: "rack-focus" },
  ]);
});

test("reel-storyboard --check passes on storyboard.example.json and rejects malformed boards", () => {
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);

  const ok = run([exampleBoard, "--check"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /ok: 3 panels, 8\.0s \(480f @ 60fps\)/);

  const badPath = join(dir, "bad.json");
  writeFileSync(
    badPath,
    JSON.stringify({
      title: "",
      aspect: "21:9",
      panels: [
        { id: "P01", beat: "first", duration: 2, shotSize: "CU", cameraMove: "Static", action: "a" },
        { id: "P01", beat: "", duration: -1, shotSize: "HUGE", cameraMove: "", action: "" },
      ],
    }),
  );
  const bad = run([badPath, "--check"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /title:/);
  assert.match(bad.stderr, /aspect:/);
  assert.match(bad.stderr, /duplicate panel id "P01"/);
  assert.match(bad.stderr, /panels\[1\]\.shotSize:/);
});

test("reel-storyboard renders standalone HTML with Mark Simon arrows, Katz blocking inset, theme CSS, and brand mark", () => {
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);

  // Create a mock brand stylesheet with @import and relative font url(...)
  const tokensDir = join(dir, "brand", "tokens");
  const fontsDir = join(dir, "brand", "fonts");
  const sbDir = join(dir, "brand", "storyboard");
  mkdirSync(tokensDir, { recursive: true });
  mkdirSync(fontsDir, { recursive: true });
  mkdirSync(sbDir, { recursive: true });
  writeFileSync(join(fontsDir, "dummy.woff2"), "fontdata");
  writeFileSync(
    join(tokensDir, "brand.css"),
    `@font-face { font-family: "TestFont"; src: url("../fonts/dummy.woff2") format("woff2"); }\n:root { --brand-accent: #5de4c7; }\n`,
  );
  const themeCssPath = join(sbDir, "storyboard.css");
  writeFileSync(
    themeCssPath,
    `@import url("../tokens/brand.css");\n:root { --sb-accent: var(--brand-accent); }\n`,
  );
  const markPath = join(dir, "brand", "mark.svg");
  writeFileSync(markPath, `<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`);

  const outHtml = join(dir, "out", "storyboard.html");
  const res = run([
    exampleBoard,
    "--out",
    outHtml,
    "--theme-css",
    themeCssPath,
    "--brand-mark",
    markPath,
    "--polarity",
    "light",
    "--columns",
    "3",
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(existsSync(outHtml));

  const html = readFileSync(outHtml, "utf8");
  assert.match(html, /data-theme="light"/);
  assert.match(html, /--sb-cols: 3/);
  assert.match(html, /class="sb-mark"><svg viewBox="0 0 10 10"/);
  assert.match(html, /file:\/\/.*dummy\.woff2/);
  assert.match(html, /--brand-accent: #5de4c7/);
  // Mark Simon camera arrows & UI arrows + Katz top-down blocking inset
  assert.match(html, /class="sb-cam-hollow"/);
  assert.match(html, /DOLLY IN/);
  assert.match(html, /TOP PLAN/);
  assert.match(html, /0:00\.0 -&gt; 0:02\.4 · 144f/);
  assert.match(html, /MCU · 3D · macbook-pro-16 · 100mm macro/);
  assert.match(html, /<meta name="pine-artboard" content="1640x\d+" data-label="/);
});

test("reel-storyboard omits Katz 3D blocking inset on 2D panels", () => {
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);
  const boardPath = join(dir, "board-2d.json");
  writeFileSync(
    boardPath,
    JSON.stringify({
      title: "Tooltip micro-interaction",
      fps: 60,
      panels: [
        {
          id: "P01",
          beat: "Hover badge -> tooltip appears",
          duration: 3.0,
          shotSize: "2D",
          mode: "2d",
          device: "2d-viewport",
          cameraMove: "Static",
          action: "Pointer hovers status badge; tooltip fades in.",
        },
      ],
    }),
  );
  const outHtml = join(dir, "board-2d.html");
  const res = run([boardPath, "--out", outHtml]);
  assert.equal(res.status, 0, res.stderr);
  const html = readFileSync(outHtml, "utf8");
  assert.doesNotMatch(html, /class="sb-blocking"/);
  assert.doesNotMatch(html, /TOP PLAN/);
  assert.match(html, /2D · 2D · 2d-viewport/);
});

test("reel-storyboard --init-from bootstraps a valid storyboard.json from brief.example.json", () => {
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);
  const outJson = join(dir, "storyboard.json");
  const outHtml = join(dir, "storyboard.html");

  const brief = JSON.parse(readFileSync(exampleBrief, "utf8"));
  const starter = initStoryboardFromBrief(brief);
  assert.equal((starter.panels as unknown[]).length, 4);

  const res = run([outJson, "--init-from", exampleBrief, "--out", outHtml]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(existsSync(outJson));
  assert.ok(existsSync(outHtml));

  const check = run([outJson, "--check"]);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /ok: 4 panels, 30\.0s \(1800f @ 60fps\)/);
});

test("reel-storyboard --png rasterizes full height without clipping and updates pine-artboard meta", () => {
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(chrome)) return;
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);

  // Build a tall 4-panel (2x2) board with rich multi-line metadata that exceeds
  // the legacy 1425px hardcoded PNG cap and the 900px desktop viewport height.
  const longAction =
    "Opens directly in the desktop workbench with a populated sidebar, active thread on the left, and live preview pane on the right demonstrating real-time telemetry, mode-gated approvals, and crisp state transitions across every interactive region.";
  const tallBoardPath = join(dir, "tall-board.json");
  writeFileSync(
    tallBoardPath,
    JSON.stringify({
      title: "Tall 4-panel shooting board",
      subtitle: "Verifies full-height PNG rasterization and exact pine-artboard metadata",
      aspect: "16:9",
      fps: 60,
      columns: 2,
      direction: "swiss-flat",
      look: "alabaster",
      lighting: "studio-overhead",
      camera: "75mm-apo",
      panels: ["P01", "P02", "P03", "P04"].map((id, idx) => ({
        id,
        beat: `Beat ${idx + 1}: Detailed multi-line panel title describing the UI interaction`,
        duration: 2.8,
        shotSize: "MCU",
        mode: "3d",
        device: "dell-xps-laptop",
        lens: "75mm macro",
        cameraMove: "Slow macro glide across bezel and live viewport with subtle parallax",
        action: longAction,
        audio: "Soft tactile click + subtle mechanical sweep",
        transition: "Hard cut on beat",
        notes: "Verify bottom row and footer remain fully visible with zero clipping.",
      })),
    }),
  );

  const outHtml = join(dir, "storyboard.html");
  const outPng = join(dir, "storyboard.png");

  const res = run([tallBoardPath, "--out", outHtml, "--png", outPng]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(existsSync(outPng));
  assert.ok(statSync(outPng).size > 20_000, "PNG should contain rendered sheet");
  const pngBuf = readFileSync(outPng);
  const header = pngBuf.subarray(0, 8);
  assert.deepEqual([...header], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const pngW = pngBuf.readUInt32BE(16);
  const pngH = pngBuf.readUInt32BE(20);
  assert.equal(pngW, 2560, "2-column board renders at 1280px @ 2x");
  assert.ok(
    pngH > 2950,
    `expected full-height 2x PNG (> 2950px, not clipped at legacy 2850px), got ${pngH}`,
  );

  const html = readFileSync(outHtml, "utf8");
  const metaMatch = /<meta name="pine-artboard" content="(\d+)x(\d+)"/.exec(html);
  assert.ok(metaMatch, "HTML should contain pine-artboard meta tag");
  assert.equal(Number(metaMatch[1]), 1280);
  const cssHeight = Math.round(pngH / 2);
  assert.ok(
    Number(metaMatch[2]) >= cssHeight,
    `pine-artboard height (${metaMatch[2]}) should be >= measured CSS height (${cssHeight})`,
  );
});

test("estimateStoryboardHeight and updateArtboardMeta scale cleanly with board layout", () => {
  const raw = JSON.parse(readFileSync(exampleBoard, "utf8"));
  const { storyboard } = validateStoryboard(raw);
  assert.ok(storyboard);
  const w = artboardWidthForStoryboard(storyboard);
  const h = estimateStoryboardHeight(storyboard, w);
  assert.ok(h >= 820 && h <= 4096, `unexpected estimated height ${h}`);

  const updated = updateArtboardMeta(
    `<meta name="pine-artboard" content="1280x900" data-label="Test">`,
    1280,
    1730,
  );
  assert.equal(updated, `<meta name="pine-artboard" content="1280x1730" data-label="Test">`);
});

test("reel-storyboard --panels-dir writes uniform per-panel HTML artboards alongside the full sheet", () => {
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);
  const outHtml = join(dir, "storyboard.html");
  const panelsDir = join(dir, "panels");

  const res = run([exampleBoard, "--out", outHtml, "--panels-dir", panelsDir]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /3 panel frames.*P01\.html, P02\.html, P03\.html/);

  const raw = JSON.parse(readFileSync(exampleBoard, "utf8"));
  const { storyboard } = validateStoryboard(raw);
  assert.ok(storyboard);
  const rendered = renderPanelFramesHtml(storyboard);
  assert.equal(rendered.length, 3);
  assert.equal(panelFrameFilename(storyboard.panels[0]), "P01.html");

  const heights = new Set<number>();
  for (const id of ["P01", "P02", "P03"]) {
    const pPath = join(panelsDir, `${id}.html`);
    assert.ok(existsSync(pPath), `missing ${id}.html`);
    const html = readFileSync(pPath, "utf8");
    assert.match(html, new RegExp(`data-panel-id="${id}"`));
    assert.match(html, /class="sb-single"/);
    const meta = /<meta name="pine-artboard" content="(\d+)x(\d+)" data-label="([^"]+)"/.exec(
      html,
    );
    assert.ok(meta, `${id}.html should include pine-artboard meta`);
    assert.equal(Number(meta[1]), 760);
    assert.ok(Number(meta[2]) >= 540 && Number(meta[2]) <= 4096);
    assert.ok(meta[3].startsWith(`${id} — `));
    heights.add(Number(meta[2]));
  }
  assert.equal(heights.size, 1, "all panel artboards in a strip should share uniform height");
});
