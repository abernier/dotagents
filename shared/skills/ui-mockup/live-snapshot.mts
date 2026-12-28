/**
 * Live HTML+CSS snapshot capture for ui-mockup and Pine Design.
 *
 * Captures a running app (Mobile + Desktop) via headless Chrome for Testing
 * over built-in CDP WebSocket into ONE shared compiled `theme.css`, thin
 * editable HTML frames (`mobile.html` / `desktop.html`), offline `./assets/`,
 * and an optional non-destructive `xray.css` overlay.
 */

import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  escapeHtml,
  validateDomGateReport,
  type DomGateEntry,
  type ZoneKind,
} from "./xray-artboard.mts";

export interface ViewportSpec {
  width: number;
  height: number;
  mobile: boolean;
  deviceScaleFactor?: number;
  label?: string;
}

export interface XRaySelectorRule {
  selector: string;
  kind: ZoneKind;
  note?: string;
}

export interface ExtraThemeBlock {
  selector: string;
  tokens: Record<string, string>;
}

export interface SnapshotScreenSpec {
  name?: string;
  label?: string;
  url: string;
  waitSelector?: string;
  settleMs?: number;
  mobile?: Partial<ViewportSpec> | false;
  desktop?: Partial<ViewportSpec> | false;
  xray?: XRaySelectorRule[];
}

export interface SnapshotSpec {
  screens: SnapshotScreenSpec[];
  mobile?: Partial<ViewportSpec>;
  desktop?: Partial<ViewportSpec>;
  waitSelector?: string;
  settleMs?: number;
  extraThemes?: ExtraThemeBlock[];
}

export interface ExtractedStylesheet {
  href: string;
  rules: string[];
}

export interface HoistedThemeBlock {
  selector: string;
  tokens: Record<string, string>;
}

export interface HtmlRootAttributes {
  className?: string;
  dataTheme?: string;
  dataMode?: string;
  dataColorScheme?: string;
}

export interface TransformHtmlOptions {
  width: number;
  height: number;
  label: string;
  viewportLabel: string;
  themeHref?: string;
  xrayHref?: string;
  hasXray?: boolean;
}

export interface SnapshotCaptureOptions {
  outDir: string;
  chromePath?: string;
  noGate?: boolean;
}

export interface SnapshotFrameResult {
  screen: string;
  viewport: "mobile" | "desktop";
  file: string;
  width: number;
  height: number;
  label: string;
  gate: DomGateEntry;
  xrayCount: number;
  errorDetails?: string[];
}

export interface SnapshotResult {
  outDir: string;
  themeCss: string;
  xrayCss: string | null;
  assets: string[];
  frames: SnapshotFrameResult[];
  gatePassed: boolean;
  gateFailures: string[];
}

export interface ParsedSnapshotCli {
  help: boolean;
  outDir: string;
  chromePath?: string;
  noGate: boolean;
  spec: SnapshotSpec;
}

export type AssetResolver = (
  rawUrl: string,
  baseUrl: string,
) => Promise<string> | string;

export const DEFAULT_VIEWPORTS: Record<"mobile" | "desktop", ViewportSpec> = {
  mobile: {
    width: 390,
    height: 790,
    mobile: true,
    deviceScaleFactor: 2,
    label: "Mobile",
  },
  desktop: {
    width: 1200,
    height: 820,
    mobile: false,
    deviceScaleFactor: 2,
    label: "Desktop",
  },
};

export const DEFAULT_SETTLE_MS = 250;

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "font/woff2": ".woff2",
  "font/woff": ".woff",
  "font/ttf": ".ttf",
  "font/otf": ".otf",
  "application/font-woff2": ".woff2",
  "application/font-woff": ".woff",
  "application/vnd.ms-fontobject": ".eot",
  "text/css": ".css",
};

/** Parse a `WxH` viewport string (e.g. `390x790` or `1200×820`). */
export function parseViewportSize(raw: string): {
  width: number;
  height: number;
} {
  const match = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(raw);
  if (!match) {
    throw new Error(
      `Invalid viewport size "${raw}": expected WxH (e.g. 390x790)`,
    );
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    throw new Error(
      `Invalid viewport size "${raw}": dimensions must be positive`,
    );
  }
  return { width, height };
}

/** Normalize a raw JSON spec into a canonical `SnapshotSpec`. */
export function normalizeSnapshotSpec(raw: unknown): SnapshotSpec {
  if (Array.isArray(raw)) {
    return validateSnapshotSpec({ screens: raw as SnapshotScreenSpec[] });
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("screens" in obj && Array.isArray(obj.screens)) {
      return validateSnapshotSpec(obj as unknown as SnapshotSpec);
    }
    if ("url" in obj && typeof obj.url === "string") {
      const { extraThemes, ...screen } = obj;
      return validateSnapshotSpec({
        screens: [screen as unknown as SnapshotScreenSpec],
        extraThemes: Array.isArray(extraThemes)
          ? (extraThemes as ExtraThemeBlock[])
          : undefined,
      });
    }
  }
  throw new Error(
    "Snapshot spec must be a screen object with url, an array of screens, or { screens: [...] }",
  );
}

function validateSnapshotSpec(spec: SnapshotSpec): SnapshotSpec {
  if (!Array.isArray(spec.screens) || spec.screens.length === 0) {
    throw new Error("Snapshot spec must include at least one screen");
  }
  for (const [i, screen] of spec.screens.entries()) {
    if (!screen || typeof screen.url !== "string" || !screen.url.trim()) {
      throw new Error(`Snapshot screen #${i + 1}: "url" is required`);
    }
    for (const [j, rule] of (screen.xray ?? []).entries()) {
      if (!rule?.selector?.trim()) {
        throw new Error(
          `Snapshot screen #${i + 1} xray #${j + 1}: "selector" is required`,
        );
      }
      if (rule.kind !== "new" && rule.kind !== "modified") {
        throw new Error(
          `Snapshot screen #${i + 1} xray #${j + 1}: "kind" must be "new" or "modified"`,
        );
      }
    }
  }
  return spec;
}

export function slugifyScreenName(raw: string, fallback: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

export function frameOutputFilename(
  screenSlug: string,
  viewport: "mobile" | "desktop",
  screenCount: number,
): string {
  return screenCount <= 1
    ? `${viewport}.html`
    : `${screenSlug}-${viewport}.html`;
}

/**
 * Determine the top-level CSS selector where inline `--*` properties from
 * `document.documentElement.style` should be hoisted so Pine Design detects
 * the active mode and switching Light/Dark is never shadowed.
 */
export function detectHoistSelector(attrs: HtmlRootAttributes): string {
  if (attrs.dataTheme?.trim()) {
    return `[data-theme="${escapeCssAttrValue(attrs.dataTheme.trim())}"]`;
  }
  if (attrs.dataMode?.trim()) {
    return `[data-mode="${escapeCssAttrValue(attrs.dataMode.trim())}"]`;
  }
  if (attrs.dataColorScheme?.trim()) {
    return `[data-color-scheme="${escapeCssAttrValue(attrs.dataColorScheme.trim())}"]`;
  }
  const classes = new Set(
    (attrs.className ?? "").trim().split(/\s+/).filter(Boolean),
  );
  if (classes.has("dark")) return ".dark";
  if (classes.has("light")) return ".light";
  return ":root";
}

function escapeCssAttrValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/**
 * Strip `--*` CSS custom property declarations from an inline `style` value
 * while preserving non-custom declarations (such as `color-scheme: dark`).
 */
export function stripCustomPropsFromInlineStyle(styleValue: string): string {
  const kept: string[] = [];
  let current = "";
  let parenDepth = 0;
  let quote: '"' | "'" | null = null;

  const flush = () => {
    const decl = current.trim();
    current = "";
    if (!decl) return;
    const colon = decl.indexOf(":");
    if (colon === -1) {
      kept.push(decl);
      return;
    }
    const prop = decl.slice(0, colon).trim();
    if (!prop.startsWith("--")) {
      kept.push(decl);
    }
  };

  for (let i = 0; i < styleValue.length; i += 1) {
    const ch = styleValue[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < styleValue.length) {
        current += styleValue[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(") {
      parenDepth += 1;
      current += ch;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
    } else if (ch === ";" && parenDepth === 0) {
      flush();
    } else {
      current += ch;
    }
  }
  flush();

  return kept.join("; ");
}

/**
 * Deduplicate CSS rule strings across viewports and screens while preserving
 * first-seen cascade order.
 */
export function dedupeCssRules(
  ruleLists: ReadonlyArray<ReadonlyArray<string>>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of ruleLists) {
    for (const raw of list) {
      const rule = raw.trim();
      if (!rule || seen.has(rule)) continue;
      seen.add(rule);
      out.push(rule);
    }
  }
  return out;
}

/** Format a CSS token map into a top-level CSS rule block. */
export function formatTokenBlock(
  selector: string,
  tokens: Record<string, string>,
): string {
  const entries = Object.entries(tokens).filter(
    ([name, val]) => name.trim().startsWith("--") && val.trim().length > 0,
  );
  if (entries.length === 0) return "";
  const lines = entries.map(
    ([name, val]) => `  ${name.trim()}: ${val.trim()};`,
  );
  return `${selector.trim()} {\n${lines.join("\n")}\n}`;
}

/** Merge hoisted token blocks sharing the same selector. */
export function mergeHoistedBlocks(
  blocks: ReadonlyArray<HoistedThemeBlock>,
): HoistedThemeBlock[] {
  const bySelector = new Map<string, Record<string, string>>();
  for (const block of blocks) {
    const sel = block.selector.trim();
    if (!sel) continue;
    let target = bySelector.get(sel);
    if (!target) {
      target = {};
      bySelector.set(sel, target);
    }
    for (const [k, v] of Object.entries(block.tokens)) {
      if (k.trim().startsWith("--") && v.trim().length > 0) {
        target[k.trim()] = v.trim();
      }
    }
  }
  return [...bySelector.entries()]
    .filter(([, tokens]) => Object.keys(tokens).length > 0)
    .map(([selector, tokens]) => ({ selector, tokens }));
}

/** Build the single shared compiled `theme.css`. */
export function buildThemeCss(params: {
  ruleLists: ReadonlyArray<ReadonlyArray<string>>;
  hoistedBlocks?: ReadonlyArray<HoistedThemeBlock>;
  extraThemes?: ReadonlyArray<ExtraThemeBlock>;
}): string {
  const sections: string[] = [];
  const rules = dedupeCssRules(params.ruleLists);
  if (rules.length > 0) {
    sections.push(rules.join("\n"));
  }

  const hoisted = mergeHoistedBlocks(params.hoistedBlocks ?? []);
  for (const block of hoisted) {
    const formatted = formatTokenBlock(block.selector, block.tokens);
    if (formatted) sections.push(formatted);
  }

  for (const extra of params.extraThemes ?? []) {
    const formatted = formatTokenBlock(extra.selector, extra.tokens);
    if (formatted) sections.push(formatted);
  }

  return sections.length > 0 ? `${sections.join("\n\n")}\n` : "";
}

/** Generate orthogonal non-destructive `xray.css` hidden when `html[data-xray-off]` is set. */
export function generateXrayCss(): string {
  return `/* Non-destructive X-Ray diff overlay (hidden when html[data-xray-off] is set) */
html:not([data-xray-off]) [data-xray="new"] {
  outline: 1.5px dashed #ff3b8d !important;
  outline-offset: 2px !important;
  box-shadow: inset 0 0 0 9999px rgba(255, 59, 141, 0.08) !important;
}

html:not([data-xray-off]) [data-xray="modified"] {
  outline: 1.5px dashed rgba(129, 140, 248, 0.72) !important;
  outline-offset: 2px !important;
  box-shadow: inset 0 0 0 9999px rgba(129, 140, 248, 0.05) !important;
}

html:not([data-xray-off]) [data-xray][data-xray-note][data-xray-static] {
  position: relative;
}

html:not([data-xray-off]) [data-xray][data-xray-note]::after {
  content: attr(data-xray-note);
  position: absolute;
  top: -18px;
  left: -1px;
  z-index: 2147483647;
  pointer-events: none;
  font-family: ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.02em;
  padding: 2px 5px;
  border-radius: 0;
  white-space: nowrap;
  background: rgba(11, 12, 16, 0.92);
}

html:not([data-xray-off]) [data-xray="new"][data-xray-note]::after {
  color: #ff3b8d;
  border: 1px solid #ff3b8d;
}

html:not([data-xray-off]) [data-xray="modified"][data-xray-note]::after {
  color: #818cf8;
  border: 1px solid rgba(129, 140, 248, 0.72);
}
`;
}

function isSkippableAssetRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("#")) return true;
  if (/^(?:data|blob|about|javascript|mailto|tel):/i.test(trimmed)) return true;
  return false;
}

export function isLocalAssetUrl(resolved: URL, pageOrigin: string): boolean {
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    return false;
  }
  if (resolved.origin === pageOrigin) return true;
  const host = resolved.hostname.toLowerCase();
  return (
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]"
  );
}

export function extensionForAsset(
  urlPathname: string,
  contentType?: string | null,
): string {
  const ext = path.posix.extname(urlPathname).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(ext)) {
    return ext;
  }
  if (contentType) {
    const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (mime in CONTENT_TYPE_EXTENSIONS) {
      return CONTENT_TYPE_EXTENSIONS[mime];
    }
  }
  return ".bin";
}

/** Rewrite CSS `url(...)` references asynchronously using `resolveAsset`. */
export async function rewriteCssAssetUrls(
  css: string,
  baseUrl: string,
  resolveAsset: AssetResolver,
): Promise<string> {
  const matches = [
    ...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi),
  ];
  if (matches.length === 0) return css;

  let out = "";
  let cursor = 0;
  for (const m of matches) {
    const full = m[0];
    const start = m.index ?? 0;
    const rawRef = m[1] ?? m[2] ?? m[3] ?? "";
    out += css.slice(cursor, start);
    if (isSkippableAssetRef(rawRef)) {
      out += full;
    } else {
      const rewritten = await resolveAsset(rawRef, baseUrl);
      out += `url("${rewritten}")`;
    }
    cursor = start + full.length;
  }
  out += css.slice(cursor);
  return out;
}

/** Rewrite HTML `<img src>`, `<source src>`, `<use href>`, `<image href>`, and inline `style` URLs. */
export async function rewriteHtmlAssetUrls(
  html: string,
  baseUrl: string,
  resolveAsset: AssetResolver,
): Promise<string> {
  const tagPattern = /<(img|source|use|image)\b([^>]*?)(\/?)>/gi;
  const tagMatches = [...html.matchAll(tagPattern)];
  let pass1 = "";
  let cursor = 0;

  for (const m of tagMatches) {
    const start = m.index ?? 0;
    const tag = m[1];
    const attrs = m[2];
    const selfClose = m[3];
    pass1 += html.slice(cursor, start);

    const attrNamePattern =
      tag.toLowerCase() === "img" || tag.toLowerCase() === "source"
        ? /\b(src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
        : /\b(href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

    const attrMatches = [...attrs.matchAll(attrNamePattern)];
    if (attrMatches.length === 0) {
      pass1 += m[0];
    } else {
      let nextAttrs = "";
      let attrCursor = 0;
      for (const am of attrMatches) {
        const aStart = am.index ?? 0;
        const attrName = am[1];
        const rawRef = am[2] ?? am[3] ?? "";
        nextAttrs += attrs.slice(attrCursor, aStart);
        if (isSkippableAssetRef(rawRef)) {
          nextAttrs += am[0];
        } else {
          const rewritten = await resolveAsset(rawRef, baseUrl);
          nextAttrs += `${attrName}="${escapeHtml(rewritten)}"`;
        }
        attrCursor = aStart + am[0].length;
      }
      nextAttrs += attrs.slice(attrCursor);
      pass1 += `<${tag}${nextAttrs}${selfClose}>`;
    }
    cursor = start + m[0].length;
  }
  pass1 += html.slice(cursor);

  // Also rewrite url(...) inside inline style attributes.
  const stylePattern = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  const styleMatches = [...pass1.matchAll(stylePattern)];
  if (styleMatches.length === 0) return pass1;

  let pass2 = "";
  let sCursor = 0;
  for (const sm of styleMatches) {
    const start = sm.index ?? 0;
    const rawStyle = sm[1] ?? sm[2] ?? "";
    pass2 += pass1.slice(sCursor, start);
    if (!/url\(/i.test(rawStyle)) {
      pass2 += sm[0];
    } else {
      const rewritten = await rewriteCssAssetUrls(
        rawStyle,
        baseUrl,
        resolveAsset,
      );
      const quote = sm[1] !== undefined ? '"' : "'";
      const escaped =
        quote === '"'
          ? rewritten.replaceAll('"', "&quot;")
          : rewritten.replaceAll("'", "&#39;");
      pass2 += `style=${quote}${escaped}${quote}`;
    }
    sCursor = start + sm[0].length;
  }
  pass2 += pass1.slice(sCursor);
  return pass2;
}

function stripCustomPropsFromHtmlTag(html: string): string {
  return html.replace(/<html\b([^>]*)>/i, (full, attrs: string) => {
    const updated = attrs.replace(
      /\s+\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
      (_m, dbl?: string, sgl?: string) => {
        const raw = dbl ?? sgl ?? "";
        const cleaned = stripCustomPropsFromInlineStyle(raw);
        if (!cleaned) return "";
        return ` style="${escapeHtml(cleaned)}"`;
      },
    );
    return `<html${updated}>`;
  });
}

function stripLinkRelTags(html: string): string {
  return html.replace(/<link\b[^>]*>/gi, (tag) => {
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!relMatch) return tag;
    const relTokens = (relMatch[1] ?? relMatch[2] ?? relMatch[3] ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (
      relTokens.includes("stylesheet") ||
      relTokens.includes("modulepreload")
    ) {
      return "";
    }
    return tag;
  });
}

/**
 * Strip runtime scripts/styles/links, remove hoisted `--*` vars from `<html style>`,
 * and inject Pine Design metadata and shared stylesheet links.
 */
export function transformSnapshotHtml(
  rawHtml: string,
  options: TransformHtmlOptions,
): string {
  let html = rawHtml;

  // Strip scripts, noscript fallbacks, inline styles, and runtime stylesheet/modulepreload links.
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  html = html.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, "");
  html = html.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "");
  html = stripLinkRelTags(html);

  // Remove any existing pine-artboard meta tag before injecting the canonical one.
  html = html.replace(
    /<meta\b[^>]*\bname\s*=\s*(?:"pine-artboard"|'pine-artboard'|pine-artboard)[^>]*>/gi,
    "",
  );

  // Strip hoisted --* custom properties from <html style="..."> so live mode switching works.
  html = stripCustomPropsFromHtmlTag(html);

  const themeHref = options.themeHref ?? "./theme.css";
  const xrayHref = options.xrayHref ?? "./xray.css";
  const artboardLabel = `${options.label} — ${options.viewportLabel}`;
  const injectedTags = [
    `<meta name="pine-artboard" content="${options.width}x${options.height}" data-label="${escapeHtml(artboardLabel)}" />`,
    `<link rel="stylesheet" href="${escapeHtml(themeHref)}" />`,
    ...(options.hasXray
      ? [`<link rel="stylesheet" href="${escapeHtml(xrayHref)}" />`]
      : []),
  ].join("\n  ");

  if (/<\/head\s*>/i.test(html)) {
    html = html.replace(/<\/head\s*>/i, `  ${injectedTags}\n</head>`);
  } else if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, (m) => `${m}\n  ${injectedTags}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(
      /<html\b[^>]*>/i,
      (m) =>
        `${m}\n<head>\n  <meta charset="utf-8" />\n  ${injectedTags}\n</head>`,
    );
  } else {
    html = `<head>\n  <meta charset="utf-8" />\n  ${injectedTags}\n</head>\n${html}`;
  }

  if (!/^\s*<!doctype\s+html/i.test(html)) {
    html = `<!doctype html>\n${html}`;
  }

  return html;
}

/** Locate Chrome for Testing (or Chromium/Chrome fallback) on macOS or Linux. */
export function findChromeBinary(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (explicitPath) {
    if (fs.existsSync(explicitPath)) return explicitPath;
    throw new Error(
      `Chrome binary not found at --chrome path: ${explicitPath}`,
    );
  }

  const envBin = env.CHROME_BIN?.trim();
  if (envBin) {
    if (fs.existsSync(envBin)) return envBin;
    throw new Error(`Chrome binary not found at CHROME_BIN: ${envBin}`);
  }

  const playwrightRoots: string[] = [];
  if (env.PLAYWRIGHT_BROWSERS_PATH?.trim()) {
    playwrightRoots.push(env.PLAYWRIGHT_BROWSERS_PATH.trim());
  }
  if (platform === "darwin") {
    playwrightRoots.push(path.join(homeDir, "Library/Caches/ms-playwright"));
  } else {
    playwrightRoots.push(path.join(homeDir, ".cache/ms-playwright"));
  }

  for (const root of playwrightRoots) {
    if (!fs.existsSync(root)) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    const chromiumDirs = entries
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort(
        (a, b) =>
          Number(b.slice("chromium-".length)) -
          Number(a.slice("chromium-".length)),
      );

    for (const dir of chromiumDirs) {
      const base = path.join(root, dir);
      const candidates =
        platform === "darwin"
          ? [
              path.join(
                base,
                "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
              ),
              path.join(
                base,
                "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
              ),
              path.join(
                base,
                "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
              ),
            ]
          : [
              path.join(base, "chrome-linux64/chrome"),
              path.join(base, "chrome-linux/chrome"),
            ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }

  const systemCandidates =
    platform === "darwin"
      ? [
          "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [
          "/usr/bin/google-chrome-for-testing",
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ];

  for (const candidate of systemCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    "Could not find Chrome for Testing or Chromium. Pass --chrome <path> or set CHROME_BIN.",
  );
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private listeners = new Set<(msg: CdpMessage) => void>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      const text =
        typeof event.data === "string" ? event.data : String(event.data);
      let msg: CdpMessage;
      try {
        msg = JSON.parse(text) as CdpMessage;
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(
            new Error(`CDP error ${msg.error.code}: ${msg.error.message}`),
          );
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }
      for (const listener of this.listeners) {
        listener(msg);
      }
    });

    const failAll = (reason: string) => {
      for (const [id, entry] of this.pending) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
      }
    };

    ws.addEventListener("close", () => failAll("CDP WebSocket closed"));
    ws.addEventListener("error", () => failAll("CDP WebSocket error"));
  }

  static async connect(wsUrl: string, timeoutMs = 15_000): Promise<CdpClient> {
    return new Promise<CdpClient>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to CDP at ${wsUrl}`));
      }, timeoutMs);

      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(new CdpClient(ws));
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`Failed to connect to CDP at ${wsUrl}`));
        },
        { once: true },
      );
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const payload = sessionId
      ? { id, method, params, sessionId }
      : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(payload));
    });
  }

  onEvent(listener: (msg: CdpMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

interface LaunchedChrome {
  wsUrl: string;
  child: ChildProcess;
  userDataDir: string;
}

async function launchChrome(
  chromePath: string,
  timeoutMs = 15_000,
): Promise<LaunchedChrome> {
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "xray-snapshot-chrome-"),
  );
  const args = [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--password-store=basic",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
  ];

  const child = spawn(chromePath, args, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = "";
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        done(() =>
          reject(
            new Error(
              `Timed out waiting for Chrome DevTools endpoint.\n${stderrBuf.trim()}`,
            ),
          ),
        );
      }, timeoutMs);

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderrBuf);
        if (match) {
          done(() => resolve(match[1]));
        }
      });

      child.on("error", (err) => {
        done(() => reject(err));
      });

      child.on("exit", (code, signal) => {
        done(() =>
          reject(
            new Error(
              `Chrome exited early (code=${String(code)}, signal=${String(signal)}).\n${stderrBuf.trim()}`,
            ),
          ),
        );
      });
    });

    return { wsUrl, child, userDataDir };
  } catch (err) {
    await stopChrome({ child, userDataDir });
    throw err;
  }
}

async function stopChrome(proc: {
  child: ChildProcess;
  userDataDir: string;
}): Promise<void> {
  const { child, userDataDir } = proc;
  try {
    if (child.exitCode === null && !child.killed) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            if (child.exitCode === null) child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

interface PageCapturePayload {
  baseUrl: string;
  html: string;
  rootAttrs: HtmlRootAttributes;
  inlineRootTokens: Record<string, string>;
  stylesheets: ExtractedStylesheet[];
  externalStylesheetHrefs: string[];
  xrayCount: number;
  scrollWidth: number;
  innerWidth: number;
  overflowCount: number;
  stuckSkeletons: number;
  rootTextLength: number;
}

export interface FormControlLike {
  tagName: string;
  value: string;
  checked?: boolean;
  selected?: boolean;
  textContent: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelectorAll?(selector: string): ArrayLike<FormControlLike>;
}

/**
 * Sync live runtime form control state (`value`, `checked`, `selected`, `<textarea>` text)
 * from live DOM nodes onto their cloned counterparts before serializing HTML.
 */
export function syncFormControls(
  liveControls: ArrayLike<FormControlLike>,
  cloneControls: ArrayLike<FormControlLike>,
): void {
  const count = Math.min(liveControls.length, cloneControls.length);
  for (let i = 0; i < count; i += 1) {
    const live = liveControls[i];
    const copy = cloneControls[i];
    const tag = live.tagName.toUpperCase();
    if (tag === "INPUT") {
      const type = (live.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox" || type === "radio") {
        if (live.checked) copy.setAttribute("checked", "");
        else copy.removeAttribute("checked");
      } else if (type !== "file") {
        copy.setAttribute("value", live.value);
      }
    } else if (tag === "TEXTAREA") {
      copy.textContent = live.value;
    } else if (tag === "SELECT") {
      const liveOpts = live.querySelectorAll?.("option") ?? [];
      const copyOpts = copy.querySelectorAll?.("option") ?? [];
      const optCount = Math.min(liveOpts.length, copyOpts.length);
      for (let j = 0; j < optCount; j += 1) {
        if (liveOpts[j].selected) copyOpts[j].setAttribute("selected", "");
        else copyOpts[j].removeAttribute("selected");
      }
    }
  }
}

function buildInPageCaptureScript(params: {
  viewportWidth: number;
  waitSelector?: string;
  settleMs: number;
  xray: XRaySelectorRule[];
}): string {
  const cfg = JSON.stringify(params);
  return `(async () => {
    const cfg = ${cfg};
    try {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
    } catch {}

    if (cfg.waitSelector) {
      const deadline = Date.now() + 15000;
      while (!document.querySelector(cfg.waitSelector)) {
        if (Date.now() > deadline) {
          throw new Error("Timed out waiting for selector: " + cfg.waitSelector);
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    if (cfg.settleMs > 0) {
      await new Promise((r) => setTimeout(r, cfg.settleMs));
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    // Under CDP mobile emulation, Chromium widens window.innerWidth to fit overflowing
    // content; clamp against the requested viewport width so horizontal overflow is caught.
    const innerWidth = Math.min(window.innerWidth, cfg.viewportWidth);
    const scrollWidth = document.documentElement
      ? Math.max(document.documentElement.scrollWidth, window.innerWidth)
      : 0;

    function isClippedByAncestor(el) {
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        const cs = getComputedStyle(cur);
        const ox = cs.overflowX;
        if (ox === "hidden" || ox === "clip" || ox === "scroll" || ox === "auto") {
          const r = cur.getBoundingClientRect();
          if (r.right <= innerWidth + 2) return true;
        }
        cur = cur.parentElement;
      }
      return false;
    }

    let overflowCount = 0;
    const skipTags = new Set(["HTML", "BODY", "HEAD", "SCRIPT", "STYLE", "LINK", "META", "TITLE"]);
    for (const el of document.querySelectorAll("*")) {
      if (skipTags.has(el.tagName)) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.right > innerWidth + 2 && !isClippedByAncestor(el)) {
        overflowCount += 1;
      }
    }

    let stuckSkeletons = 0;
    const skeletonSelector = '[aria-busy="true"], [data-skeleton], [data-slot="skeleton"], .skeleton, [class*="skeleton" i]';
    for (const el of document.querySelectorAll(skeletonSelector)) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        stuckSkeletons += 1;
      }
    }

    const rootTextLength = (document.body && document.body.innerText ? document.body.innerText : "").trim().length;

    let xrayCount = 0;
    for (const rule of cfg.xray || []) {
      const matched = document.querySelectorAll(rule.selector);
      for (const el of matched) {
        el.setAttribute("data-xray", rule.kind);
        if (rule.note) {
          el.setAttribute("data-xray-note", rule.note);
          if (getComputedStyle(el).position === "static") {
            el.setAttribute("data-xray-static", "");
          }
        }
        xrayCount += 1;
      }
    }

    const stylesheets = [];
    const externalStylesheetHrefs = [];
    for (const sheet of Array.from(document.styleSheets)) {
      const href = sheet.href || document.baseURI;
      try {
        const rules = Array.from(sheet.cssRules).map((r) => r.cssText);
        if (rules.length > 0) {
          stylesheets.push({ href, rules });
        }
      } catch {
        if (sheet.href) externalStylesheetHrefs.push(sheet.href);
      }
    }

    const htmlEl = document.documentElement;
    const inlineRootTokens = {};
    if (htmlEl && htmlEl.style) {
      for (let i = 0; i < htmlEl.style.length; i += 1) {
        const prop = htmlEl.style[i];
        if (prop && prop.startsWith("--")) {
          const val = htmlEl.style.getPropertyValue(prop).trim();
          if (val) inlineRootTokens[prop] = val;
        }
      }
    }

    const rootAttrs = {
      className: htmlEl.getAttribute("class") || undefined,
      dataTheme: htmlEl.getAttribute("data-theme") || undefined,
      dataMode: htmlEl.getAttribute("data-mode") || undefined,
      dataColorScheme: htmlEl.getAttribute("data-color-scheme") || undefined,
    };

    const clone = htmlEl.cloneNode(true);
    const liveControls = htmlEl.querySelectorAll("input, textarea, select");
    const cloneControls = clone.querySelectorAll("input, textarea, select");
    const count = Math.min(liveControls.length, cloneControls.length);
    for (let i = 0; i < count; i += 1) {
      const live = liveControls[i];
      const copy = cloneControls[i];
      const tag = live.tagName;
      if (tag === "INPUT") {
        const type = (live.getAttribute("type") || "text").toLowerCase();
        if (type === "checkbox" || type === "radio") {
          if (live.checked) copy.setAttribute("checked", "");
          else copy.removeAttribute("checked");
        } else if (type !== "file") {
          copy.setAttribute("value", live.value);
        }
      } else if (tag === "TEXTAREA") {
        copy.textContent = live.value;
      } else if (tag === "SELECT") {
        const liveOpts = live.querySelectorAll("option");
        const copyOpts = copy.querySelectorAll("option");
        const optCount = Math.min(liveOpts.length, copyOpts.length);
        for (let j = 0; j < optCount; j += 1) {
          if (liveOpts[j].selected) copyOpts[j].setAttribute("selected", "");
          else copyOpts[j].removeAttribute("selected");
        }
      }
    }

    return {
      baseUrl: document.baseURI,
      html: "<!doctype html>\\n" + clone.outerHTML,
      rootAttrs,
      inlineRootTokens,
      stylesheets,
      externalStylesheetHrefs,
      xrayCount,
      scrollWidth,
      innerWidth,
      overflowCount,
      stuckSkeletons,
      rootTextLength,
    };
  })()`;
}

/**
 * Ignore benign `/favicon.ico` 404 network log entries that browsers emit on
 * minimal Vite/dev pages without an explicit `<link rel="icon">`.
 */
export function isBenignFaviconLogError(entry: {
  level?: string;
  source?: string;
  url?: string;
  text?: string;
}): boolean {
  if (entry.level !== "error") return false;
  const url = entry.url ?? "";
  if (entry.source === "network" && /\/favicon\.ico(?:\?|$)/i.test(url)) {
    return true;
  }
  return false;
}

async function captureSingleViewport(
  cdp: CdpClient,
  params: {
    url: string;
    viewport: ViewportSpec;
    waitSelector?: string;
    settleMs: number;
    xray: XRaySelectorRule[];
  },
): Promise<{
  payload: PageCapturePayload;
  pageErrors: number;
  errorDetails: string[];
}> {
  const { targetId } = (await cdp.send("Target.createTarget", {
    url: "about:blank",
  })) as { targetId: string };

  try {
    const { sessionId } = (await cdp.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    })) as { sessionId: string };

    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Log.enable", {}, sessionId);
    await cdp.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width: params.viewport.width,
        height: params.viewport.height,
        deviceScaleFactor: params.viewport.deviceScaleFactor ?? 2,
        mobile: params.viewport.mobile,
      },
      sessionId,
    );

    let pageErrors = 0;
    const errorDetails: string[] = [];
    let resolveLoad: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });

    const off = cdp.onEvent((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Runtime.exceptionThrown") {
        pageErrors += 1;
        const details = msg.params?.exceptionDetails as
          { text?: string; exception?: { description?: string } } | undefined;
        const text =
          details?.exception?.description ??
          details?.text ??
          "Uncaught exception";
        errorDetails.push(text);
      } else if (msg.method === "Log.entryAdded") {
        const entry = msg.params?.entry as
          | { level?: string; source?: string; url?: string; text?: string }
          | undefined;
        if (entry?.level === "error" && !isBenignFaviconLogError(entry)) {
          pageErrors += 1;
          const loc = entry.url ? ` (${entry.url})` : "";
          errorDetails.push(`${entry.text ?? "Browser log error"}${loc}`);
        }
      } else if (msg.method === "Page.loadEventFired") {
        resolveLoad?.();
      }
    });

    try {
      const nav = (await cdp.send(
        "Page.navigate",
        { url: params.url },
        sessionId,
      )) as { errorText?: string };
      if (nav.errorText) {
        throw new Error(
          `Navigation failed for ${params.url}: ${nav.errorText}`,
        );
      }

      let loadTimer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          loadPromise,
          new Promise<never>((_, reject) => {
            loadTimer = setTimeout(
              () =>
                reject(
                  new Error(`Timed out waiting for page load: ${params.url}`),
                ),
              30_000,
            );
          }),
        ]);
      } finally {
        if (loadTimer) clearTimeout(loadTimer);
      }

      const evalRes = (await cdp.send(
        "Runtime.evaluate",
        {
          expression: buildInPageCaptureScript({
            viewportWidth: params.viewport.width,
            waitSelector: params.waitSelector,
            settleMs: params.settleMs,
            xray: params.xray,
          }),
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId,
        45_000,
      )) as {
        result?: { value?: PageCapturePayload };
        exceptionDetails?: {
          text?: string;
          exception?: { description?: string };
        };
      };

      if (evalRes.exceptionDetails) {
        const detail =
          evalRes.exceptionDetails.exception?.description ??
          evalRes.exceptionDetails.text ??
          "Evaluation failed";
        throw new Error(
          `Snapshot evaluation error on ${params.url}: ${detail}`,
        );
      }
      if (!evalRes.result?.value) {
        throw new Error(
          `Snapshot evaluation returned empty result for ${params.url}`,
        );
      }

      return { payload: evalRes.result.value, pageErrors, errorDetails };
    } finally {
      off();
    }
  } finally {
    try {
      await cdp.send("Target.closeTarget", { targetId });
    } catch {
      // ignore close errors during teardown
    }
  }
}

/**
 * Capture live HTML+CSS snapshots for all screens and viewports in `spec`.
 */
export async function captureLiveSnapshot(
  spec: SnapshotSpec,
  options: SnapshotCaptureOptions,
): Promise<SnapshotResult> {
  const outDir = path.resolve(options.outDir);
  const chromePath = findChromeBinary(options.chromePath);
  const chrome = await launchChrome(chromePath);

  const assetCache = new Map<string, string>();
  const writtenAssets = new Map<string, Buffer>();

  const makeAssetResolver = (pageOrigin: string): AssetResolver => {
    return async (rawUrl: string, baseUrl: string): Promise<string> => {
      if (isSkippableAssetRef(rawUrl)) return rawUrl;
      let resolved: URL;
      try {
        resolved = new URL(rawUrl, baseUrl);
      } catch {
        return rawUrl;
      }
      if (!isLocalAssetUrl(resolved, pageOrigin)) return rawUrl;

      const fragment = resolved.hash;
      const fetchKey = `${resolved.origin}${resolved.pathname}${resolved.search}`;
      const cached = assetCache.get(fetchKey);
      if (cached) return `${cached}${fragment}`;

      try {
        const res = await fetch(fetchKey);
        if (!res.ok) {
          return rawUrl;
        }
        const bytes = Buffer.from(await res.arrayBuffer());
        const hash = crypto
          .createHash("sha1")
          .update(bytes)
          .digest("hex")
          .slice(0, 12);
        const ext = extensionForAsset(
          resolved.pathname,
          res.headers.get("content-type"),
        );
        const relPath = `./assets/${hash}${ext}`;
        assetCache.set(fetchKey, relPath);
        writtenAssets.set(`${hash}${ext}`, bytes);
        return `${relPath}${fragment}`;
      } catch {
        return rawUrl;
      }
    };
  };

  const ruleLists: string[][] = [];
  const hoistedBlocks: HoistedThemeBlock[] = [];
  const pendingFrames: Array<{
    meta: SnapshotFrameResult;
    html: string;
  }> = [];
  const usedSlugs = new Set<string>();
  let anyXray = false;

  try {
    const cdp = await CdpClient.connect(chrome.wsUrl);
    try {
      for (const [idx, screen] of spec.screens.entries()) {
        const fallbackSlug = `screen-${String(idx + 1).padStart(2, "0")}`;
        let slug = slugifyScreenName(
          screen.name ?? screen.label ?? fallbackSlug,
          fallbackSlug,
        );
        if (usedSlugs.has(slug)) {
          let suffix = 2;
          while (usedSlugs.has(`${slug}-${suffix}`)) suffix += 1;
          slug = `${slug}-${suffix}`;
        }
        usedSlugs.add(slug);

        const screenLabel =
          screen.label?.trim() || screen.name?.trim() || "Screen";
        const pageOrigin = new URL(screen.url).origin;
        const resolveAsset = makeAssetResolver(pageOrigin);

        const viewportsToRun: Array<{
          key: "mobile" | "desktop";
          vp: ViewportSpec;
        }> = [];
        for (const key of ["mobile", "desktop"] as const) {
          if (screen[key] === false) continue;
          const vp: ViewportSpec = {
            ...DEFAULT_VIEWPORTS[key],
            ...(spec[key] ?? {}),
            ...(screen[key] ?? {}),
          };
          viewportsToRun.push({ key, vp });
        }

        for (const { key, vp } of viewportsToRun) {
          const { payload, pageErrors, errorDetails } =
            await captureSingleViewport(cdp, {
              url: screen.url,
              viewport: vp,
              waitSelector: screen.waitSelector ?? spec.waitSelector,
              settleMs: screen.settleMs ?? spec.settleMs ?? DEFAULT_SETTLE_MS,
              xray: screen.xray ?? [],
            });

          const gate: DomGateEntry = {
            view: slug,
            viewport: `${vp.width}x${vp.height}`,
            pageErrors,
            scrollWidth: payload.scrollWidth,
            innerWidth: payload.innerWidth,
            overflowCount: payload.overflowCount,
            stuckSkeletons: payload.stuckSkeletons,
            rootTextLength: payload.rootTextLength,
          };

          for (const sheet of payload.stylesheets) {
            const rewrittenRules: string[] = [];
            for (const rule of sheet.rules) {
              rewrittenRules.push(
                await rewriteCssAssetUrls(rule, sheet.href, resolveAsset),
              );
            }
            ruleLists.push(rewrittenRules);
          }

          for (const href of payload.externalStylesheetHrefs) {
            try {
              const resolved = new URL(href, payload.baseUrl);
              if (!isLocalAssetUrl(resolved, pageOrigin)) continue;
              const res = await fetch(resolved.toString());
              if (!res.ok) continue;
              const cssText = await res.text();
              if (!cssText.trim()) continue;
              ruleLists.push([
                await rewriteCssAssetUrls(
                  cssText,
                  resolved.toString(),
                  resolveAsset,
                ),
              ]);
            } catch {
              // ignore unreachable external stylesheet
            }
          }

          if (Object.keys(payload.inlineRootTokens).length > 0) {
            hoistedBlocks.push({
              selector: detectHoistSelector(payload.rootAttrs),
              tokens: payload.inlineRootTokens,
            });
          }

          const hasXray = payload.xrayCount > 0;
          if (hasXray) anyXray = true;

          const rewrittenHtml = await rewriteHtmlAssetUrls(
            payload.html,
            payload.baseUrl,
            resolveAsset,
          );
          const vpLabel = vp.label ?? (key === "mobile" ? "Mobile" : "Desktop");
          const finalHtml = transformSnapshotHtml(rewrittenHtml, {
            width: vp.width,
            height: vp.height,
            label: screenLabel,
            viewportLabel: vpLabel,
            hasXray,
          });

          const fileName = frameOutputFilename(slug, key, spec.screens.length);
          pendingFrames.push({
            meta: {
              screen: slug,
              viewport: key,
              file: path.join(outDir, fileName),
              width: vp.width,
              height: vp.height,
              label: `${screenLabel} — ${vpLabel}`,
              gate,
              xrayCount: payload.xrayCount,
              ...(errorDetails.length > 0 ? { errorDetails } : {}),
            },
            html: finalHtml,
          });
        }
      }
    } finally {
      cdp.close();
    }
  } finally {
    await stopChrome(chrome);
  }

  const gateEntries = pendingFrames.map((f) => f.meta.gate);
  const gateFailures = validateDomGateReport(gateEntries);
  const gatePassed = gateFailures.length === 0;

  if (!gatePassed && !options.noGate) {
    return {
      outDir,
      themeCss: path.join(outDir, "theme.css"),
      xrayCss: anyXray ? path.join(outDir, "xray.css") : null,
      assets: [],
      frames: pendingFrames.map((f) => f.meta),
      gatePassed: false,
      gateFailures,
    };
  }

  fs.mkdirSync(outDir, { recursive: true });

  const themeCssContent = buildThemeCss({
    ruleLists,
    hoistedBlocks,
    extraThemes: spec.extraThemes,
  });
  const themeCssPath = path.join(outDir, "theme.css");
  fs.writeFileSync(themeCssPath, themeCssContent, "utf8");

  let xrayCssPath: string | null = null;
  if (anyXray) {
    xrayCssPath = path.join(outDir, "xray.css");
    fs.writeFileSync(xrayCssPath, generateXrayCss(), "utf8");
  }

  const assetPaths: string[] = [];
  if (writtenAssets.size > 0) {
    const assetsDir = path.join(outDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    for (const [name, bytes] of writtenAssets) {
      const fullPath = path.join(assetsDir, name);
      fs.writeFileSync(fullPath, bytes);
      assetPaths.push(fullPath);
    }
  }

  for (const frame of pendingFrames) {
    fs.writeFileSync(frame.meta.file, frame.html, "utf8");
  }

  return {
    outDir,
    themeCss: themeCssPath,
    xrayCss: xrayCssPath,
    assets: assetPaths,
    frames: pendingFrames.map((f) => f.meta),
    gatePassed,
    gateFailures,
  };
}

export function snapshotUsage(): string {
  return [
    "Usage:",
    "  xray-artboard snapshot --spec <file|-> --out-dir <dir> [--chrome <path>] [--no-gate]",
    "  xray-artboard snapshot --url <http://127.0.0.1:...> --out-dir <dir> [--name <slug>] [--label <title>] [--mobile WxH] [--desktop WxH] [--wait-selector <css>] [--settle-ms <n>] [--chrome <path>] [--no-gate]",
  ].join("\n");
}

function readSpecJson(source: string): unknown {
  const raw =
    source === "-"
      ? fs.readFileSync(0, "utf8")
      : fs.readFileSync(source, "utf8");
  return JSON.parse(raw);
}

/** Parse `xray-artboard snapshot` CLI arguments into structured options and spec. */
export function parseSnapshotCliArgs(
  argv: string[],
  readJson: (source: string) => unknown = readSpecJson,
): ParsedSnapshotCli {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: "boolean", short: "h", default: false },
      spec: { type: "string" },
      url: { type: "string" },
      "out-dir": { type: "string" },
      name: { type: "string" },
      label: { type: "string" },
      mobile: { type: "string" },
      desktop: { type: "string" },
      "wait-selector": { type: "string" },
      "settle-ms": { type: "string" },
      chrome: { type: "string" },
      "no-gate": { type: "boolean", default: false },
    },
    strict: true,
  });

  if (values.help) {
    return {
      help: true,
      outDir: "",
      noGate: false,
      spec: { screens: [] },
    };
  }

  if (!values["out-dir"]?.trim()) {
    throw new Error("xray-artboard snapshot: --out-dir <dir> is required");
  }

  if (values.spec && values.url) {
    throw new Error(
      "xray-artboard snapshot: pass either --spec or --url, not both",
    );
  }
  if (!values.spec && !values.url) {
    throw new Error(
      "xray-artboard snapshot: --spec <file|-> or --url <url> is required",
    );
  }

  let spec: SnapshotSpec;
  if (values.spec) {
    spec = normalizeSnapshotSpec(readJson(values.spec));
  } else {
    const settleMs =
      values["settle-ms"] !== undefined
        ? Number(values["settle-ms"])
        : undefined;
    if (
      settleMs !== undefined &&
      (!Number.isFinite(settleMs) || settleMs < 0)
    ) {
      throw new Error(
        `xray-artboard snapshot: invalid --settle-ms "${values["settle-ms"]}"`,
      );
    }
    const screen: SnapshotScreenSpec = {
      url: values.url!,
      name: values.name,
      label: values.label,
      waitSelector: values["wait-selector"],
      settleMs,
      mobile: values.mobile ? parseViewportSize(values.mobile) : undefined,
      desktop: values.desktop ? parseViewportSize(values.desktop) : undefined,
    };
    spec = validateSnapshotSpec({ screens: [screen] });
  }

  return {
    help: false,
    outDir: values["out-dir"],
    chromePath: values.chrome,
    noGate: Boolean(values["no-gate"]),
    spec,
  };
}

/** Run the `xray-artboard snapshot` subcommand. */
export async function runSnapshotCli(argv: string[]): Promise<number> {
  let parsed: ParsedSnapshotCli;
  try {
    parsed = parseSnapshotCliArgs(argv);
  } catch (err) {
    process.stderr.write(
      `${err instanceof Error ? err.message : String(err)}\n${snapshotUsage()}\n`,
    );
    return 2;
  }

  if (parsed.help) {
    process.stdout.write(`${snapshotUsage()}\n`);
    return 0;
  }

  const result = await captureLiveSnapshot(parsed.spec, {
    outDir: parsed.outDir,
    chromePath: parsed.chromePath,
    noGate: parsed.noGate,
  });

  if (!result.gatePassed && !parsed.noGate) {
    const details = result.frames.flatMap((f) =>
      (f.errorDetails ?? []).map(
        (msg) => `${f.screen} [${f.width}x${f.height}]: ${msg}`,
      ),
    );
    const detailBlock =
      details.length > 0
        ? `\nPage error details:\n- ${details.join("\n- ")}\n`
        : "";
    process.stderr.write(
      `DOM gate failed:\n- ${result.gateFailures.join("\n- ")}\n${detailBlock}`,
    );
    return 1;
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}
