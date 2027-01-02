import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  renderArtboardHtml,
  validateArtboardSpec,
  validateDomGateReport,
  type ArtboardSpec,
} from "./xray-artboard.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const binPath = path.join(here, "bin/xray-artboard");

function sampleSpec(overrides: Partial<ArtboardSpec> = {}): ArtboardSpec {
  return {
    file: "01-agents-list.html",
    label: "01 — Settings > Agents",
    title: "Settings > Agents — Import agent",
    subtitle: "New Import agent action next to New agent",
    badge: "PR #663",
    mobile: {
      image: "assets/01-mobile.png",
      width: 390,
      height: 790,
      zones: [{ x: 24, y: 120, w: 140, h: 36, kind: "new", note: "import" }],
    },
    desktop: {
      image: "assets/01-desktop.png",
      width: 1200,
      height: 820,
      zones: [
        { x: 860, y: 92, w: 124, h: 34, kind: "new" },
        {
          x: 280,
          y: 200,
          w: 400,
          h: 60,
          kind: "modified",
          note: "copy",
        },
      ],
    },
    ...overrides,
  };
}

test("renderArtboardHtml emits pine-artboard meta, X-Ray toggle, legend, and escaped content", () => {
  const html = renderArtboardHtml(
    sampleSpec({ title: "Settings <Agents> & More" }),
  );
  assert.match(
    html,
    /<meta name="pine-artboard" content="1700x960" data-label="01 — Settings &gt; Agents" \/>/,
  );
  assert.match(html, /Settings &lt;Agents&gt; &amp; More/);
  assert.match(html, /X-Ray: ON/);
  assert.match(html, /Unframed = unchanged/);
  assert.match(html, /xr-zone--new/);
  assert.match(html, /xr-zone--modified/);
  assert.match(html, /left:860px;top:92px;width:124px;height:34px;/);
});

test("validateArtboardSpec rejects vertical and horizontal overflow clipping", () => {
  const tallErrors = validateArtboardSpec(
    sampleSpec({
      desktop: { image: "assets/d.png", width: 1200, height: 860 },
    }),
  );
  assert.ok(tallErrors.some((e) => e.includes("vertical content")));

  const wideErrors = validateArtboardSpec(
    sampleSpec({
      desktop: { image: "assets/d.png", width: 1300, height: 820 },
    }),
  );
  assert.ok(wideErrors.some((e) => e.includes("horizontal content")));
});

test("validateArtboardSpec rejects out-of-bounds X-Ray zones", () => {
  const errors = validateArtboardSpec(
    sampleSpec({
      mobile: {
        image: "assets/m.png",
        width: 390,
        height: 790,
        zones: [{ x: 350, y: 10, w: 60, h: 30, kind: "new" }],
      },
    }),
  );
  assert.ok(errors.some((e) => e.includes("exceeds frame width 390")));
});

test("validateArtboardSpec requireZones flags frames with empty or missing zones", () => {
  const errors = validateArtboardSpec(
    sampleSpec({
      mobile: { image: "assets/m.png", width: 390, height: 790, zones: [] },
    }),
    { requireZones: true },
  );
  assert.ok(errors.some((e) => e.includes("at least one X-Ray zone")));
});

test("validateDomGateReport passes clean captures and flags defects", () => {
  assert.deepEqual(
    validateDomGateReport([
      {
        view: "01-agents",
        viewport: "390x790",
        pageErrors: 0,
        scrollWidth: 390,
        innerWidth: 390,
        overflowCount: 0,
        stuckSkeletons: 0,
        rootTextLength: 420,
      },
    ]),
    [],
  );

  const failures = validateDomGateReport([
    {
      view: "01-agents",
      viewport: "390x790",
      pageErrors: 1,
      scrollWidth: 405,
      innerWidth: 390,
      overflowCount: 2,
      stuckSkeletons: 1,
      rootTextLength: 0,
    },
  ]);
  assert.equal(failures.length, 5);
});

test("CLI render writes artboards and verifies assets, check-gate exits cleanly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-artboard-test-"));
  try {
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "assets/01-mobile.png"), "png");
    fs.writeFileSync(path.join(dir, "assets/01-desktop.png"), "png");
    const specPath = path.join(dir, "spec.json");
    fs.writeFileSync(
      specPath,
      JSON.stringify({ screens: [sampleSpec()] }),
      "utf8",
    );

    const renderRes = spawnSync(
      binPath,
      ["render", "--spec", specPath, "--out-dir", dir],
      { encoding: "utf8" },
    );
    assert.equal(renderRes.status, 0, renderRes.stderr);
    const outFile = path.join(dir, "01-agents-list.html");
    assert.ok(fs.existsSync(outFile));

    const gatePath = path.join(dir, "gate.json");
    fs.writeFileSync(
      gatePath,
      JSON.stringify([
        {
          view: "01-agents-list",
          viewport: "390x790",
          pageErrors: 0,
          scrollWidth: 390,
          innerWidth: 390,
          overflowCount: 0,
          stuckSkeletons: 0,
          rootTextLength: 100,
        },
      ]),
      "utf8",
    );
    const gateRes = spawnSync(binPath, ["check-gate", gatePath], {
      encoding: "utf8",
    });
    assert.equal(gateRes.status, 0, gateRes.stderr);
    assert.match(gateRes.stdout, /DOM gate passed \(1\/1\)/);

    fs.rmSync(path.join(dir, "assets/01-desktop.png"));
    const missingAssetRes = spawnSync(
      binPath,
      ["render", "--spec", specPath, "--out-dir", dir],
      { encoding: "utf8" },
    );
    assert.equal(missingAssetRes.status, 1);
    assert.match(missingAssetRes.stderr, /missing image asset/);

    fs.writeFileSync(path.join(dir, "assets/01-desktop.png"), "png");
    const emptySpecPath = path.join(dir, "empty-zones.json");
    fs.writeFileSync(
      emptySpecPath,
      JSON.stringify({
        screens: [
          sampleSpec({
            mobile: {
              image: "assets/01-mobile.png",
              width: 390,
              height: 790,
              zones: [],
            },
          }),
        ],
      }),
      "utf8",
    );
    const emptyZonesRes = spawnSync(
      binPath,
      ["render", "--spec", emptySpecPath, "--out-dir", dir],
      { encoding: "utf8" },
    );
    assert.equal(emptyZonesRes.status, 1);
    assert.match(emptyZonesRes.stderr, /at least one X-Ray zone/);

    const allowedEmptyRes = spawnSync(
      binPath,
      [
        "render",
        "--spec",
        emptySpecPath,
        "--out-dir",
        dir,
        "--allow-empty-zones",
      ],
      { encoding: "utf8" },
    );
    assert.equal(allowedEmptyRes.status, 0, allowedEmptyRes.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
