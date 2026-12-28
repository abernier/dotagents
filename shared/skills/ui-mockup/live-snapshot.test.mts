import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildThemeCss,
  dedupeCssRules,
  detectHoistSelector,
  extensionForAsset,
  findChromeBinary,
  frameOutputFilename,
  generateXrayCss,
  isLocalAssetUrl,
  normalizeSnapshotSpec,
  parseSnapshotCliArgs,
  parseViewportSize,
  rewriteCssAssetUrls,
  rewriteHtmlAssetUrls,
  slugifyScreenName,
  stripCustomPropsFromInlineStyle,
  syncFormControls,
  transformSnapshotHtml,
  type FormControlLike,
} from "./live-snapshot.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const binPath = path.join(here, "bin/xray-artboard");

function availableChrome(): string | null {
  try {
    return findChromeBinary();
  } catch {
    return null;
  }
}

function runBin(
  args: string[],
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

test("dedupeCssRules preserves cascade order and removes duplicate rules", () => {
  const deduped = dedupeCssRules([
    ["body { margin: 0; }", "  .btn { color: red; }  ", ""],
    [".btn { color: red; }", ".card { padding: 8px; }"],
    ["body { margin: 0; }", ".desktop-only { display: flex; }"],
  ]);
  assert.deepEqual(deduped, [
    "body { margin: 0; }",
    ".btn { color: red; }",
    ".card { padding: 8px; }",
    ".desktop-only { display: flex; }",
  ]);
});

test("detectHoistSelector resolves data-theme, data-mode, data-color-scheme, classes, and :root", () => {
  assert.equal(
    detectHoistSelector({ dataTheme: "nord", className: "dark" }),
    '[data-theme="nord"]',
  );
  assert.equal(detectHoistSelector({ dataMode: "dim" }), '[data-mode="dim"]');
  assert.equal(
    detectHoistSelector({ dataColorScheme: "dark" }),
    '[data-color-scheme="dark"]',
  );
  assert.equal(detectHoistSelector({ className: "antialiased dark" }), ".dark");
  assert.equal(detectHoistSelector({ className: "light" }), ".light");
  assert.equal(detectHoistSelector({ className: "antialiased" }), ":root");
  assert.equal(detectHoistSelector({}), ":root");
});

test("stripCustomPropsFromInlineStyle drops --* declarations and preserves other declarations", () => {
  assert.equal(
    stripCustomPropsFromInlineStyle(
      "--bg: #111; color-scheme: dark; --font: 'Inter; Sans'; font-size: 16px; --accent: rgb(1, 2, 3)",
    ),
    "color-scheme: dark; font-size: 16px",
  );
  assert.equal(stripCustomPropsFromInlineStyle("--bg: #111; --fg: #fff;"), "");
});

test("buildThemeCss merges hoisted blocks and appends extraThemes at top level", () => {
  const css = buildThemeCss({
    ruleLists: [
      [":root { --radius: 8px; }", "body { background: var(--bg); }"],
      [
        "body { background: var(--bg); }",
        ".card { border-radius: var(--radius); }",
      ],
    ],
    hoistedBlocks: [
      { selector: ".dark", tokens: { "--bg": "#0b0c10", "--fg": "#f4f4f6" } },
      {
        selector: ".dark",
        tokens: { "--fg": "#f4f4f6", "--muted": "#98a0b3" },
      },
    ],
    extraThemes: [
      { selector: ".light", tokens: { "--bg": "#ffffff", "--fg": "#111827" } },
    ],
  });

  assert.match(css, /:root \{ --radius: 8px; \}/);
  assert.equal(css.match(/body \{ background: var\(--bg\); \}/g)?.length, 1);
  assert.match(
    css,
    /\.dark \{\n  --bg: #0b0c10;\n  --fg: #f4f4f6;\n  --muted: #98a0b3;\n\}/,
  );
  assert.match(css, /\.light \{\n  --bg: #ffffff;\n  --fg: #111827;\n\}/);
  assert.ok(css.indexOf(".dark {") < css.indexOf(".light {"));
});

test("transformSnapshotHtml strips runtime tags, strips root --* inline styles, and injects artboard meta + links", () => {
  const input = `<!doctype html>
<html lang="en" class="dark" style="--bg: #111; color-scheme: dark; --fg: #eee">
<head>
  <meta charset="utf-8" />
  <meta name="pine-artboard" content="100x100" />
  <link rel="modulepreload" href="/assets/app.js" />
  <link rel="stylesheet" href="/assets/app.css" />
  <link rel="icon" href="/favicon.ico" />
  <style>.inline { color: red; }</style>
  <script type="module" src="/src/main.tsx"></script>
</head>
<body>
  <noscript>Enable JS</noscript>
  <main data-xray="new" data-xray-note="badge">Hello</main>
  <script>window.__BOOT__ = true;</script>
</body>
</html>`;

  const withXray = transformSnapshotHtml(input, {
    width: 390,
    height: 790,
    label: "Settings",
    viewportLabel: "Mobile",
    hasXray: true,
  });

  assert.doesNotMatch(withXray, /<script\b/i);
  assert.doesNotMatch(withXray, /<noscript\b/i);
  assert.doesNotMatch(withXray, /<style\b/i);
  assert.doesNotMatch(withXray, /rel="modulepreload"/i);
  assert.doesNotMatch(withXray, /href="\/assets\/app\.css"/i);
  assert.match(withXray, /<link rel="icon" href="\/favicon\.ico" \/>/);
  assert.match(
    withXray,
    /<html lang="en" class="dark" style="color-scheme: dark">/,
  );
  assert.doesNotMatch(withXray, /--bg:/);
  assert.match(
    withXray,
    /<meta name="pine-artboard" content="390x790" data-label="Settings — Mobile" \/>/,
  );
  assert.match(withXray, /<link rel="stylesheet" href="\.\/theme\.css" \/>/);
  assert.match(withXray, /<link rel="stylesheet" href="\.\/xray\.css" \/>/);
  assert.match(withXray, /data-xray="new" data-xray-note="badge"/);

  const withoutXray = transformSnapshotHtml(
    `<html style="--bg: #111"><head></head><body>Hi</body></html>`,
    {
      width: 1200,
      height: 820,
      label: "Home",
      viewportLabel: "Desktop",
      hasXray: false,
    },
  );
  assert.match(withoutXray, /^<!doctype html>\n<html>/);
  assert.doesNotMatch(withoutXray, /xray\.css/);
  assert.match(withoutXray, /href="\.\/theme\.css"/);
});

test("syncFormControls copies live input, checkbox, textarea, and select states onto clones", () => {
  function makeMockControl(init: {
    tagName: string;
    value?: string;
    checked?: boolean;
    selected?: boolean;
    attrs?: Record<string, string>;
    options?: FormControlLike[];
  }): FormControlLike & { attrs: Map<string, string> } {
    const attrs = new Map<string, string>(Object.entries(init.attrs ?? {}));
    return {
      tagName: init.tagName,
      value: init.value ?? "",
      checked: init.checked,
      selected: init.selected,
      textContent: null,
      attrs,
      getAttribute: (n) => attrs.get(n) ?? null,
      setAttribute: (n, v) => {
        attrs.set(n, v);
      },
      removeAttribute: (n) => {
        attrs.delete(n);
      },
      querySelectorAll: () => init.options ?? [],
    };
  }

  const liveText = makeMockControl({
    tagName: "INPUT",
    value: "Alice",
    attrs: { type: "text" },
  });
  const cloneText = makeMockControl({
    tagName: "INPUT",
    attrs: { type: "text" },
  });

  const liveCheck = makeMockControl({
    tagName: "INPUT",
    checked: true,
    attrs: { type: "checkbox" },
  });
  const cloneCheck = makeMockControl({
    tagName: "INPUT",
    attrs: { type: "checkbox" },
  });

  const liveUncheck = makeMockControl({
    tagName: "INPUT",
    checked: false,
    attrs: { type: "radio" },
  });
  const cloneUncheck = makeMockControl({
    tagName: "INPUT",
    attrs: { type: "radio", checked: "" },
  });

  const liveFile = makeMockControl({
    tagName: "INPUT",
    value: "C:\\fakepath\\a.txt",
    attrs: { type: "file" },
  });
  const cloneFile = makeMockControl({
    tagName: "INPUT",
    attrs: { type: "file" },
  });

  const liveArea = makeMockControl({
    tagName: "TEXTAREA",
    value: "Line 1\nLine 2",
  });
  const cloneArea = makeMockControl({ tagName: "TEXTAREA" });

  const liveOpt1 = makeMockControl({ tagName: "OPTION", selected: false });
  const liveOpt2 = makeMockControl({ tagName: "OPTION", selected: true });
  const cloneOpt1 = makeMockControl({
    tagName: "OPTION",
    attrs: { selected: "" },
  });
  const cloneOpt2 = makeMockControl({ tagName: "OPTION" });
  const liveSelect = makeMockControl({
    tagName: "SELECT",
    options: [liveOpt1, liveOpt2],
  });
  const cloneSelect = makeMockControl({
    tagName: "SELECT",
    options: [cloneOpt1, cloneOpt2],
  });

  syncFormControls(
    [liveText, liveCheck, liveUncheck, liveFile, liveArea, liveSelect],
    [cloneText, cloneCheck, cloneUncheck, cloneFile, cloneArea, cloneSelect],
  );

  assert.equal(cloneText.attrs.get("value"), "Alice");
  assert.equal(cloneCheck.attrs.get("checked"), "");
  assert.equal(cloneUncheck.attrs.has("checked"), false);
  assert.equal(cloneFile.attrs.has("value"), false);
  assert.equal(cloneArea.textContent, "Line 1\nLine 2");
  assert.equal(cloneOpt1.attrs.has("selected"), false);
  assert.equal(cloneOpt2.attrs.get("selected"), "");
});

test("rewriteCssAssetUrls and rewriteHtmlAssetUrls rewrite local refs and keep data:/#refs intact", async () => {
  const seen: Array<[string, string]> = [];
  const resolver = (raw: string, base: string) => {
    seen.push([raw, base]);
    const url = new URL(raw, base);
    return `./assets/deadbeef1234${extensionForAsset(url.pathname)}${url.hash}`;
  };

  const css = `
    @font-face { src: url('./inter.woff2') format('woff2'); }
    .hero { background: url(/img/hero.png); }
    .inline { background: url("data:image/svg+xml,<svg/>"); }
  `;
  const rewrittenCss = await rewriteCssAssetUrls(
    css,
    "http://127.0.0.1:4173/assets/app.css",
    resolver,
  );
  assert.match(rewrittenCss, /url\("\.\/assets\/deadbeef1234\.woff2"\)/);
  assert.match(rewrittenCss, /url\("\.\/assets\/deadbeef1234\.png"\)/);
  assert.match(rewrittenCss, /data:image\/svg\+xml/);

  const html = `
    <img src="/logo.svg" alt="Logo" />
    <img src="data:image/png;base64,AAA" alt="Inline" />
    <svg><use href="/sprite.svg#icon-check"></use><use href="#local"></use></svg>
    <div style="background-image: url('/bg.webp')"></div>
  `;
  const rewrittenHtml = await rewriteHtmlAssetUrls(
    html,
    "http://127.0.0.1:4173/settings",
    resolver,
  );
  assert.match(
    rewrittenHtml,
    /<img src="\.\/assets\/deadbeef1234\.svg" alt="Logo" \/>/,
  );
  assert.match(rewrittenHtml, /src="data:image\/png;base64,AAA"/);
  assert.match(
    rewrittenHtml,
    /<use href="\.\/assets\/deadbeef1234\.svg#icon-check"><\/use>/,
  );
  assert.match(rewrittenHtml, /<use href="#local"><\/use>/);
  assert.match(
    rewrittenHtml,
    /background-image: url\(&quot;\.\/assets\/deadbeef1234\.webp&quot;\)/,
  );
  assert.ok(seen.length >= 5);

  assert.equal(
    isLocalAssetUrl(
      new URL("http://127.0.0.1:5173/a.png"),
      "http://127.0.0.1:5173",
    ),
    true,
  );
  assert.equal(
    isLocalAssetUrl(
      new URL("http://localhost:3000/a.png"),
      "http://127.0.0.1:5173",
    ),
    true,
  );
  assert.equal(
    isLocalAssetUrl(
      new URL("https://cdn.example.com/a.png"),
      "http://127.0.0.1:5173",
    ),
    false,
  );
  assert.equal(
    extensionForAsset("/avatar", "image/webp; charset=utf-8"),
    ".webp",
  );
  assert.equal(extensionForAsset("/unknown"), ".bin");
});

test("generateXrayCss uses orthogonal magenta/indigo palette and hides cleanly under html[data-xray-off]", () => {
  const css = generateXrayCss();
  assert.match(css, /html:not\(\[data-xray-off\]\) \[data-xray="new"\]/);
  assert.match(css, /#ff3b8d/);
  assert.match(css, /html:not\(\[data-xray-off\]\) \[data-xray="modified"\]/);
  assert.match(css, /#818cf8/);
  assert.match(css, /content: attr\(data-xray-note\)/);
  assert.match(
    css,
    /html:not\(\[data-xray-off\]\) \[data-xray\]\[data-xray-note\]\[data-xray-static\] \{\n  position: relative;\n\}/,
  );
  assert.doesNotMatch(
    css,
    /html:not\(\[data-xray-off\]\) \[data-xray\]\[data-xray-note\] \{\n  position: relative;\n\}/,
  );
});

test("parseSnapshotCliArgs, normalizeSnapshotSpec, and filename helpers handle single and multi-screen specs", () => {
  assert.deepEqual(parseViewportSize("390x790"), { width: 390, height: 790 });
  assert.deepEqual(parseViewportSize("1200×820"), { width: 1200, height: 820 });
  assert.throws(() => parseViewportSize("bad"), /Invalid viewport size/);

  assert.equal(
    slugifyScreenName("Settings > Agents", "screen-01"),
    "settings-agents",
  );
  assert.equal(frameOutputFilename("agents", "mobile", 1), "mobile.html");
  assert.equal(frameOutputFilename("agents", "desktop", 1), "desktop.html");
  assert.equal(
    frameOutputFilename("agents", "mobile", 2),
    "agents-mobile.html",
  );
  assert.equal(
    frameOutputFilename("agents", "desktop", 2),
    "agents-desktop.html",
  );

  const shorthand = parseSnapshotCliArgs([
    "--url",
    "http://127.0.0.1:5173/settings",
    "--out-dir",
    "/tmp/out",
    "--name",
    "settings",
    "--label",
    "Settings",
    "--mobile",
    "390x790",
    "--desktop",
    "1280x800",
    "--wait-selector",
    "[data-ready]",
    "--settle-ms",
    "100",
    "--no-gate",
  ]);
  assert.equal(shorthand.help, false);
  assert.equal(shorthand.outDir, "/tmp/out");
  assert.equal(shorthand.noGate, true);
  assert.equal(shorthand.spec.screens.length, 1);
  assert.equal(shorthand.spec.screens[0].url, "http://127.0.0.1:5173/settings");
  assert.deepEqual(shorthand.spec.screens[0].mobile, {
    width: 390,
    height: 790,
  });
  assert.deepEqual(shorthand.spec.screens[0].desktop, {
    width: 1280,
    height: 800,
  });
  assert.equal(shorthand.spec.screens[0].settleMs, 100);

  const fromSpec = parseSnapshotCliArgs(
    ["--spec", "spec.json", "--out-dir", "/tmp/out"],
    () => ({
      screens: [
        { name: "s1", url: "http://127.0.0.1:5173/1" },
        { name: "s2", url: "http://127.0.0.1:5173/2" },
      ],
      extraThemes: [{ selector: ".light", tokens: { "--bg": "#fff" } }],
    }),
  );
  assert.equal(fromSpec.spec.screens.length, 2);
  assert.equal(fromSpec.spec.extraThemes?.length, 1);

  assert.throws(
    () => parseSnapshotCliArgs(["--url", "http://127.0.0.1:5173"]),
    /--out-dir/,
  );
  assert.throws(
    () => parseSnapshotCliArgs(["--out-dir", "/tmp/out"]),
    /--spec <file\|-> or --url <url> is required/,
  );
  assert.throws(
    () =>
      parseSnapshotCliArgs([
        "--spec",
        "a.json",
        "--url",
        "http://127.0.0.1:5173",
        "--out-dir",
        "/tmp/out",
      ]),
    /not both/,
  );
  assert.throws(
    () => normalizeSnapshotSpec({ screens: [] }),
    /at least one screen/,
  );
});

test(
  "CLI snapshot captures local HTTP app into shared theme.css, editable HTML frames, offline assets, and xray.css",
  { skip: !availableChrome() && "Chrome for Testing not installed" },
  async () => {
    const svgLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="#ff3b8d"/></svg>`;
    const svgSprite = `<svg xmlns="http://www.w3.org/2000/svg"><symbol id="star" viewBox="0 0 16 16"><path d="M8 1l2 5h5l-4 3 1 5-4-3-4 3 1-5-4-3h5z"/></symbol></svg>`;
    const appCss = `
      :root { --radius: 8px; }
      * { box-sizing: border-box; }
      body { margin: 0; font-family: sans-serif; background: var(--surface, #0b0c10); color: var(--fg, #f4f4f6); }
      .hero { padding: 16px; background-image: url(/bg.svg); background-repeat: no-repeat; }
      @media (min-width: 900px) { .hero { padding: 32px; } }
    `;
    const okHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="/app.css" />
  <style>.badge { border-radius: var(--radius); padding: 4px 8px; display: inline-block; }</style>
</head>
<body>
  <main class="hero">
    <img src="/logo.svg" width="24" height="24" alt="logo" />
    <img src="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E" width="12" height="12" alt="inline" />
    <svg width="16" height="16"><use href="/icons.svg#star"></use></svg>
    <h1 class="title">Agents</h1>
    <button id="import-btn" class="badge">Import agent</button>
    <div id="fixed-modal" style="position:fixed;top:50%;left:50%">Modal</div>
    <form>
      <input id="q" type="text" value="" />
      <input id="chk" type="checkbox" />
      <textarea id="bio"></textarea>
      <select id="role"><option value="a" selected>A</option><option value="b">B</option></select>
    </form>
  </main>
  <script>
    document.documentElement.classList.add("dark");
    document.documentElement.style.setProperty("--surface", "#101218");
    document.documentElement.style.setProperty("--fg", "#f4f4f6");
    document.documentElement.style.colorScheme = "dark";
    document.getElementById("q").value = "hello live";
    document.getElementById("chk").checked = true;
    document.getElementById("bio").value = "Synced bio";
    document.getElementById("role").value = "b";
    document.body.setAttribute("data-ready", "1");
  </script>
</body>
</html>`;

    const brokenHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body style="margin:0"><div style="width:900px;height:40px">Too wide for mobile</div></body>
</html>`;

    const server = http.createServer((req, res) => {
      if (req.url === "/app.css") {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
        res.end(appCss);
      } else if (req.url === "/logo.svg" || req.url === "/bg.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(svgLogo);
      } else if (req.url === "/icons.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(svgSprite);
      } else if (req.url === "/broken") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(brokenHtml);
      } else {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(okHtml);
      }
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "live-snapshot-test-"),
    );
    try {
      const outDir = path.join(tmpDir, "out");
      const specPath = path.join(tmpDir, "spec.json");
      fs.writeFileSync(
        specPath,
        JSON.stringify({
          screens: [
            {
              name: "agents",
              label: "Settings > Agents",
              url: `${baseUrl}/`,
              waitSelector: 'body[data-ready="1"]',
              settleMs: 50,
              xray: [
                { selector: "#import-btn", kind: "new", note: "import" },
                { selector: "#fixed-modal", kind: "new", note: "modal" },
              ],
            },
          ],
          extraThemes: [
            {
              selector: ".light",
              tokens: { "--surface": "#ffffff", "--fg": "#111827" },
            },
          ],
        }),
        "utf8",
      );

      const res = await runBin([
        "snapshot",
        "--spec",
        specPath,
        "--out-dir",
        outDir,
      ]);
      assert.equal(res.status, 0, res.stderr);

      const summary = JSON.parse(res.stdout) as {
        gatePassed: boolean;
        themeCss: string;
        xrayCss: string | null;
        assets: string[];
        frames: Array<{ file: string; viewport: string; xrayCount: number }>;
      };
      assert.equal(summary.gatePassed, true);
      assert.equal(summary.frames.length, 2);
      assert.ok(fs.existsSync(summary.themeCss));
      assert.ok(summary.xrayCss && fs.existsSync(summary.xrayCss));
      assert.ok(summary.assets.length >= 2);

      const themeCss = fs.readFileSync(summary.themeCss, "utf8");
      assert.match(
        themeCss,
        /\.dark \{\n  --surface: #101218;\n  --fg: #f4f4f6;\n\}/,
      );
      assert.match(
        themeCss,
        /\.light \{\n  --surface: #ffffff;\n  --fg: #111827;\n\}/,
      );
      assert.match(themeCss, /url\("\.\/assets\/[0-9a-f]{12}\.svg"\)/);
      // Compiled rule deduplication across mobile & desktop
      assert.equal(themeCss.match(/\.badge \{/g)?.length, 1);

      const mobileHtml = fs.readFileSync(
        path.join(outDir, "mobile.html"),
        "utf8",
      );
      const desktopHtml = fs.readFileSync(
        path.join(outDir, "desktop.html"),
        "utf8",
      );

      assert.match(
        mobileHtml,
        /<meta name="pine-artboard" content="390x790" data-label="Settings &gt; Agents — Mobile" \/>/,
      );
      assert.match(
        desktopHtml,
        /<meta name="pine-artboard" content="1200x820" data-label="Settings &gt; Agents — Desktop" \/>/,
      );
      assert.match(
        mobileHtml,
        /<link rel="stylesheet" href="\.\/theme\.css" \/>/,
      );
      assert.match(
        mobileHtml,
        /<link rel="stylesheet" href="\.\/xray\.css" \/>/,
      );
      assert.doesNotMatch(mobileHtml, /<script\b/i);
      assert.doesNotMatch(mobileHtml, /<style\b/i);
      assert.doesNotMatch(mobileHtml, /--surface:/);
      assert.match(mobileHtml, /color-scheme:\s*dark/);
      assert.match(mobileHtml, /id="import-btn"[^>]*data-xray="new"/);
      assert.match(mobileHtml, /id="import-btn"[^>]*data-xray-note="import"/);
      assert.match(mobileHtml, /id="import-btn"[^>]*data-xray-static=""/);
      assert.match(mobileHtml, /id="fixed-modal"[^>]*data-xray-note="modal"/);
      assert.doesNotMatch(mobileHtml, /id="fixed-modal"[^>]*data-xray-static/);
      assert.match(mobileHtml, /id="q"[^>]*value="hello live"/);
      assert.match(mobileHtml, /id="chk"[^>]*checked=""/);
      assert.match(mobileHtml, /<textarea id="bio">Synced bio<\/textarea>/);
      assert.match(mobileHtml, /<option value="b" selected="">B<\/option>/);
      assert.match(mobileHtml, /src="\.\/assets\/[0-9a-f]{12}\.svg"/);
      assert.match(mobileHtml, /href="\.\/assets\/[0-9a-f]{12}\.svg#star"/);
      assert.match(mobileHtml, /src="data:image\/svg\+xml/);

      // Gate failure test on overflowing page
      const brokenOut = path.join(tmpDir, "broken-out");
      const failed = await runBin([
        "snapshot",
        "--url",
        `${baseUrl}/broken`,
        "--out-dir",
        brokenOut,
        "--settle-ms",
        "20",
      ]);
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /DOM gate failed/);
      assert.equal(fs.existsSync(path.join(brokenOut, "mobile.html")), false);

      // Same page with --no-gate writes files and exits 0
      const forced = await runBin([
        "snapshot",
        "--url",
        `${baseUrl}/broken`,
        "--out-dir",
        brokenOut,
        "--settle-ms",
        "20",
        "--no-gate",
      ]);
      assert.equal(forced.status, 0, forced.stderr);
      assert.ok(fs.existsSync(path.join(brokenOut, "mobile.html")));
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);
