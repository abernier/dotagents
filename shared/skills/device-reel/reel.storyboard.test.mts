// Tests for reel-storyboard: schema validation, brief bootstrapping,
// 3-value SVG + Mark Simon arrows + Katz blocking inset HTML generation,
// external theme CSS inlining, and headless Chrome PNG rasterization.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  formatTimecode,
  inferCameraArrows,
  inferDeviceType,
  initStoryboardFromBrief,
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

test("reel-storyboard --png rasterizes a real PNG when Chrome is installed", () => {
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(chrome)) return;
  const dir = scratchDirectory();
  const run = command("reel-storyboard", dir);
  const outHtml = join(dir, "storyboard.html");
  const outPng = join(dir, "storyboard.png");

  const res = run([exampleBoard, "--out", outHtml, "--png", outPng]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(existsSync(outPng));
  assert.ok(statSync(outPng).size > 20_000, "PNG should contain rendered sheet");
  const header = readFileSync(outPng).subarray(0, 8);
  assert.deepEqual([...header], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});
