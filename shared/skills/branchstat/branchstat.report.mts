/**
 * Render the branch-size report from a `cloc --git --diff --json --by-file`
 * payload on stdin, classify paths into buckets, resolve `branchstat.json`,
 * and scan a repository for `/branchstat init`.
 *
 * Usage — `branchstat.sh` is the entry point; it passes every render option, so
 * none of them defaults here:
 *   cloc … | node --experimental-strip-types branchstat.report.mts --render …
 *   printf '%s\n' <path> … | node … --classify [--config <path>]
 *   node … --print-excludes [--config <path>]
 *   git ls-files | node … --init-scan --root <dir> [--config <path>]
 *
 * `branchstat.sh` owns everything that talks to git and cloc: base resolution,
 * the working-tree snapshot, pathspecs/cloc flags, the comment footer. This
 * file owns configuration loading (including recursive `extends`), language-
 * agnostic bucketing, the module rollup (`dot` or `dir`), and the renderers.
 *
 * TypeScript, run without a build step: Node strips the types (≥ 22.6), and
 * `tsx` covers anything older. So every construct here stays erasable — no
 * enums, no namespaces, no parameter properties — and uses Node stdlib only.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";

/** A cloc `--by-file` section: one entry per path, in a diff sub-object. */
interface ClocSection {
  [path: string]: { code?: number; comment?: number } | undefined;
}

/** The three `cloc --diff` sections, plus the totals row it appends. */
interface ClocDiff {
  added?: ClocSection;
  modified?: ClocSection;
  removed?: ClocSection;
  SUM?: {
    added?: { comment?: number; blank?: number };
    modified?: { comment?: number; blank?: number };
    removed?: { comment?: number; blank?: number };
  };
}

type Bucket = "source" | "tests" | "config";
type RollupMode = "dot" | "dir";

/** Shape of `branchstat.json` on disk. */
interface RawConfig {
  $schema?: string;
  extends?: string | string[];
  defaults?: boolean;
  rollup?: RollupMode;
  exclude?: string[];
  tests?: string[];
  config?: string[];
  source?: string[];
}

/** Fully merged configuration after `extends` and universal defaults. */
interface ResolvedConfig {
  defaults: boolean;
  rollup: RollupMode;
  exclude: string[];
  tests: string[];
  config: string[];
  source: string[];
}

/** One changed file: its counts, and its name split for the module rollup. */
interface FileRow {
  f: string;
  b: Bucket;
  /** Lines added. */
  a: number;
  /** Lines modified. */
  m: number;
  /** Lines removed. */
  r: number;
  /** Net, `a - r`. */
  n: number;
  /** Lines touched, `a + m + r` — how the report ranks. */
  c: number;
  /** Whether its unit is new: dot-family absent at base (`dot`), or file absent at base (`dir`). */
  fresh: boolean;
  /** Prefix kept ahead of every segment (directory in `dot` mode, "" in `dir`). */
  pre: string;
  /** Segments the rollup splits on (dot-segments in `dot` mode, path parts in `dir`). */
  s: string[];
}

/** Counts summed over a set of rows: a module row, or a bucket total. */
interface Totals {
  a: number;
  m: number;
  r: number;
  n: number;
  c: number;
}

/** One level of the rollup: the rows sharing a key, and what they add up to. */
interface Entry extends Totals {
  key: string;
  rows: FileRow[];
}

/** A bucket section of the report: its rows and their total. */
interface Group extends Totals {
  b: Bucket;
  rows: FileRow[];
}

/**
 * A row the rollup decided to emit, before it knows what shade to paint it.
 * `f` is a file, `g` a module header, `x` the "… and n more" elision.
 */
type Node =
  | { t: "f"; row: FileRow; d: number }
  | { t: "g"; e: Entry; d: number }
  | { t: "x"; n: number; d: number };

// ---------------------------------------------------------------------------
// Universal, language-agnostic defaults
// ---------------------------------------------------------------------------

// Kept deliberately free of any language or framework bias. Ecosystem-specific
// patterns (Storybook, Vite, Gradle, Xcode, Kotlin/Swift test naming, etc.)
// belong in each repository's `branchstat.json`, or in a shared root config
// referenced via `extends`.
const DEFAULT_EXCLUDES = [
  "*.lock",
  "*-lock.*",
  "*.md",
  "*.mdx",
  "docs/",
  ".changeset/",
  "dist/",
  "build/",
  "coverage/",
  "vendor/",
  "public/",
  "assets/",
  "fixtures/",
  "__snapshots__/",
  ".claude/worktrees/",
];

const DEFAULT_TESTS = ["*.test.*", "*.spec.*", "tests/", "__tests__/", "e2e/"];

const DEFAULT_CONFIG = [
  "*.yml",
  "*.yaml",
  "*.toml",
  "branchstat.json",
  ".github/",
  ".husky/",
  ".vscode/",
  ".claude/*.json",
  ".*",
];

// ---------------------------------------------------------------------------
// Config loading (`branchstat.json` + recursive `extends`)
// ---------------------------------------------------------------------------

function fail(msg: string): never {
  process.stderr.write(`branchstat: ${msg}\n`);
  process.exit(2);
}

function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

function resolveConfigTarget(target: string, fromDir?: string): string {
  const expanded = expandHome(target);
  const abs = fromDir ? resolve(fromDir, expanded) : resolve(expanded);
  if (existsSync(abs) && statSync(abs).isDirectory()) {
    return join(abs, "branchstat.json");
  }
  return abs;
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

function assertStringArray(
  value: unknown,
  field: string,
  filePath: string,
): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string" && item.trim() !== "")
  ) {
    fail(`${filePath}: "${field}" must be an array of non-empty strings`);
  }
  return value;
}

function parseRawConfig(filePath: string): RawConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    fail(`invalid JSON in ${filePath}: ${detail}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail(`${filePath}: root value must be a JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set([
    "$schema",
    "extends",
    "defaults",
    "rollup",
    "exclude",
    "tests",
    "config",
    "source",
  ]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      fail(`${filePath}: unknown key "${key}"`);
    }
  }
  if (obj.defaults !== undefined && typeof obj.defaults !== "boolean") {
    fail(`${filePath}: "defaults" must be a boolean`);
  }
  if (
    obj.rollup !== undefined &&
    obj.rollup !== "dot" &&
    obj.rollup !== "dir"
  ) {
    fail(`${filePath}: "rollup" must be "dot" or "dir"`);
  }
  if (obj.extends !== undefined) {
    const ok =
      (typeof obj.extends === "string" && obj.extends.trim() !== "") ||
      (Array.isArray(obj.extends) &&
        obj.extends.every(
          (item) => typeof item === "string" && item.trim() !== "",
        ));
    if (!ok) {
      fail(
        `${filePath}: "extends" must be a non-empty string or array of strings`,
      );
    }
  }
  return {
    extends: obj.extends as string | string[] | undefined,
    defaults: obj.defaults as boolean | undefined,
    rollup: obj.rollup as RollupMode | undefined,
    exclude: assertStringArray(obj.exclude, "exclude", filePath),
    tests: assertStringArray(obj.tests, "tests", filePath),
    config: assertStringArray(obj.config, "config", filePath),
    source: assertStringArray(obj.source, "source", filePath),
  };
}

interface PartialConfig {
  defaults?: boolean;
  rollup?: RollupMode;
  exclude: string[];
  tests: string[];
  config: string[];
  source: string[];
}

function loadConfigChain(
  filePath: string,
  seen: Set<string>,
  extendedBy?: string,
): PartialConfig {
  if (!existsSync(filePath)) {
    const via = extendedBy ? ` (extended from ${extendedBy})` : "";
    fail(`config not found: ${filePath}${via}`);
  }
  const canonical = realpathSync(filePath);
  if (seen.has(canonical)) {
    fail(`config extends cycle involving ${canonical}`);
  }
  seen.add(canonical);

  const raw = parseRawConfig(canonical);
  const acc: PartialConfig = {
    exclude: [],
    tests: [],
    config: [],
    source: [],
  };

  const parents =
    raw.extends === undefined
      ? []
      : Array.isArray(raw.extends)
        ? raw.extends
        : [raw.extends];
  const baseDir = dirname(canonical);
  for (const parentRef of parents) {
    const parentPath = resolveConfigTarget(parentRef, baseDir);
    const parent = loadConfigChain(parentPath, seen, canonical);
    if (parent.defaults !== undefined) acc.defaults = parent.defaults;
    if (parent.rollup !== undefined) acc.rollup = parent.rollup;
    acc.exclude.push(...parent.exclude);
    acc.tests.push(...parent.tests);
    acc.config.push(...parent.config);
    acc.source.push(...parent.source);
  }

  seen.delete(canonical);

  if (raw.defaults !== undefined) acc.defaults = raw.defaults;
  if (raw.rollup !== undefined) acc.rollup = raw.rollup;
  acc.exclude.push(...(raw.exclude ?? []));
  acc.tests.push(...(raw.tests ?? []));
  acc.config.push(...(raw.config ?? []));
  acc.source.push(...(raw.source ?? []));

  return acc;
}

function loadConfig(configPath?: string): ResolvedConfig {
  if (!configPath) {
    return {
      defaults: true,
      rollup: "dot",
      exclude: [...DEFAULT_EXCLUDES],
      tests: [...DEFAULT_TESTS],
      config: [...DEFAULT_CONFIG],
      source: [],
    };
  }
  const target = resolveConfigTarget(configPath);
  const merged = loadConfigChain(target, new Set());
  const useDefaults = merged.defaults ?? true;
  return {
    defaults: useDefaults,
    rollup: merged.rollup ?? "dot",
    exclude: dedupe([
      ...(useDefaults ? DEFAULT_EXCLUDES : []),
      ...merged.exclude,
    ]),
    tests: dedupe([...(useDefaults ? DEFAULT_TESTS : []), ...merged.tests]),
    config: dedupe([...(useDefaults ? DEFAULT_CONFIG : []), ...merged.config]),
    source: dedupe(merged.source),
  };
}

// ---------------------------------------------------------------------------
// Glob matching — one syntax across `exclude`, `tests`, `config`, `source`
// ---------------------------------------------------------------------------

// Translate a glob fragment into regex source:
// `**/` matches zero or more directories, `**` matches anything,
// `*` matches any run of non-slash characters, everything else is literal.
function globBodyToRegex(body: string): string {
  let out = "";
  for (let i = 0; i < body.length;) {
    if (body.startsWith("**/", i)) {
      out += "(?:.+/)?";
      i += 3;
    } else if (body.startsWith("**", i)) {
      out += ".*";
      i += 2;
    } else if (body[i] === "*") {
      out += "[^/]*";
      i += 1;
    } else {
      out += body[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  return out;
}

// Compile one glob pattern into a RegExp matching repo-relative POSIX paths:
// - Trailing `/` → directory (`androidTest/` at any depth, `/docs/` at root).
// - No `/` → basename (`*Test.kt`, `*.gradle`, `Info.plist`, `.*`).
// - With `/` → relative path (`.claude/*.json`, `res/xml/*.xml`, `**/res/xml/*.xml`).
function globToRegExp(pattern: string): RegExp {
  let p = pattern.trim();
  if (p.startsWith("./")) p = p.slice(2);

  if (p.endsWith("/")) {
    let anchored = p.startsWith("/");
    let dir = p.slice(anchored ? 1 : 0, -1);
    if (dir.startsWith("**/")) {
      dir = dir.slice(3);
      anchored = false;
    }
    const prefix = anchored ? "^" : "(^|/)";
    return new RegExp(`${prefix}${globBodyToRegex(dir)}(/|$)`);
  }

  if (!p.includes("/")) {
    return new RegExp(`(^|/)${globBodyToRegex(p)}$`);
  }

  const raw = p.startsWith("/") ? p.slice(1) : p;
  return new RegExp(`^${globBodyToRegex(raw)}$`);
}

function compileMatcher(patterns: string[]): (path: string) => boolean {
  const regexes = patterns.map(globToRegExp);
  return (path: string) => regexes.some((re) => re.test(path));
}

// ---------------------------------------------------------------------------
// CLI flag parsing
// ---------------------------------------------------------------------------

const BOOL_FLAGS = new Set(["classify", "print-excludes", "init-scan"]);
const bools = new Set<string>();
const flags = new Map<string, string>();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (!arg.startsWith("--")) continue;
  const name = arg.slice(2);
  if (BOOL_FLAGS.has(name)) {
    bools.add(name);
    continue;
  }
  flags.set(name, argv[i + 1] ?? "");
  i += 1;
}
const opt = (name: string) => flags.get(name) ?? "";
const configPath = opt("config") || undefined;
const cfg = loadConfig(configPath);

// --print-excludes lets `branchstat.sh` share the exact resolved exclude list
// (after `defaults` and recursive `extends`) without re-implementing JSON
// traversal in bash.
if (bools.has("print-excludes")) {
  if (cfg.exclude.length > 0) console.log(cfg.exclude.join("\n"));
  process.exit(0);
}

const isExcluded = compileMatcher(cfg.exclude);
const isForcedSource = compileMatcher(cfg.source);
const isTest = compileMatcher(cfg.tests);
const isConfig = compileMatcher(cfg.config);

// Precedence: explicit `source` rescue > `tests` > `config` > `source` fallback.
const bucketOf = (path: string): Bucket =>
  isForcedSource(path)
    ? "source"
    : isTest(path)
      ? "tests"
      : isConfig(path)
        ? "config"
        : "source";

const classifyPath = (path: string): Bucket | "excluded" =>
  isExcluded(path) ? "excluded" : bucketOf(path);

const stdin = readFileSync(0, "utf8");

// --classify exposes the bucketing on its own: it is the only real logic here,
// it drifts silently when a naming convention changes, and it answers "why is
// this file counted as source?" without re-reading the rules.
if (bools.has("classify")) {
  const lines = stdin.split("\n").filter((l) => l !== "");
  console.log(lines.map((l) => `${classifyPath(l)} ${l}`).join("\n"));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// `--init-scan`: read-only inventory to feed `/branchstat init`
// ---------------------------------------------------------------------------

if (bools.has("init-scan")) {
  const rootDir = resolve(opt("root") || process.cwd());
  const tracked = stdin.split("\n").filter((l) => l !== "");

  // Walk up from parent of rootDir to $HOME to find candidate shared configs
  // that this repo could `extends`.
  const home = resolve(homedir());
  const parentConfigs: string[] = [];
  let cur = dirname(rootDir);
  while (cur !== dirname(cur)) {
    const cand = join(cur, "branchstat.json");
    if (existsSync(cand)) {
      const rel = relative(rootDir, cur) || ".";
      parentConfigs.push(`${rel} (${cand})`);
    }
    if (cur === home) break;
    cur = dirname(cur);
  }

  const counts = { source: 0, tests: 0, config: 0, excluded: 0 };
  const dirCounts = new Map<string, number>();
  const extCounts = new Map<string, number>();
  const suspectSource: string[] = [];
  let dotScopedFiles = 0;
  let plainSourceFiles = 0;

  const SUSPECT_TEST_RE =
    /(^|\/)(test|spec|__mocks__|mocks|storybook|\.storybook|androidTest|iosTest|uitest|integration)s?(\/|$)|((Test|Tests|Spec|Specs|Mock|Mocks|Story|Stories)\.[^/]+$)/i;
  const SUSPECT_CONFIG_RE =
    /(^|\/)(package\.json|tsconfig[^/]*\.json|components\.json|vercel\.json|bench\.json|manifest\.json|gradle\.properties|AndroidManifest\.xml|Info\.plist|Podfile(\.lock)?|Package\.swift|Gemfile(\.lock)?|Brewfile|Procfile|Justfile|Makefile|Dockerfile[^/]*|CMakeLists\.txt|BUILD(\.bazel)?|WORKSPACE(\.bazel)?|gradlew(\.bat)?|settings\.gradle(\.kts)?|build\.gradle(\.kts)?)$|\.(config(\.[^/]+)?\.[a-z]+|gradle(\.kts)?|plist|pbxproj|xcconfig|entitlements|storyboard|xib|xcworkspacedata|xml|json|properties|cfg|ini|conf|lockb|resolved|lockfile|snap|mk|cmake)$/i;
  const SUSPECT_GENERATED_RE =
    /(^|\/)(generated|gen|codegen|vendor|third[_-]party|components\/ui|gradle\/wrapper|\.agents|\.windsurf|\.cursor|results|baselines?|snapshots?)(\/|$)/i;

  for (const f of tracked) {
    const cls = classifyPath(f);
    counts[cls] += 1;

    const parts = f.split("/");
    const topDir =
      parts.length === 1
        ? "(root)"
        : parts.length === 2
          ? `${parts[0]}/`
          : `${parts[0]}/${parts[1]}/`;
    dirCounts.set(topDir, (dirCounts.get(topDir) ?? 0) + 1);

    const baseName = parts[parts.length - 1];
    const ext = extname(baseName) || baseName;
    extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);

    if (cls === "source") {
      if (
        SUSPECT_TEST_RE.test(f) ||
        SUSPECT_CONFIG_RE.test(f) ||
        SUSPECT_GENERATED_RE.test(f)
      ) {
        suspectSource.push(f);
      } else {
        const dotParts = baseName.split(".");
        const stem =
          dotParts[0] === ""
            ? [`.${dotParts[1]}`, ...dotParts.slice(2, -1)]
            : dotParts.slice(0, -1);
        if (stem.length >= 2 && stem[stem.length - 1] !== "d") {
          dotScopedFiles += 1;
        } else {
          plainSourceFiles += 1;
        }
      }
    }
  }

  const topDirs = [...dirCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([d, n]) => `  ${d} (${n})`);

  const topExts = [...extCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([e, n]) => `${e}:${n}`);

  const totalSignal = dotScopedFiles + plainSourceFiles;
  const dotShare =
    totalSignal > 0 ? Math.round((100 * dotScopedFiles) / totalSignal) : 0;
  const rollupHint = dotScopedFiles >= 3 && dotShare >= 15 ? "dot" : "dir";

  function suspectKey(filePath: string): string {
    const dirMatch = filePath.match(
      /^(.*?\/)?(components\/ui|\.storybook|\.agents|\.windsurf|\.cursor|gradle\/wrapper|generated|codegen|__mocks__|mocks|androidTest|iosTest)\//i,
    );
    if (dirMatch) return `${dirMatch[0]}*`;
    const parts = filePath.split("/");
    const baseName = parts[parts.length - 1];
    const dir =
      parts.length === 1
        ? ""
        : parts.length === 2
          ? `${parts[0]}/`
          : `${parts[0]}/${parts[1]}/`;
    const suffixMatch = baseName.match(
      /(Test|Tests|Spec|Specs|Mock|Mocks|Story|Stories)(\.[^.]+)$/,
    );
    if (suffixMatch) return `${dir}*${suffixMatch[1]}${suffixMatch[2]}`;
    const dottedMatch = baseName.match(
      /\.(test|spec|stories|story|config|mock)(\.[^.]+)+$/i,
    );
    if (dottedMatch) return `${dir}*${dottedMatch[0]}`;
    const ext = extname(baseName);
    if (
      ext &&
      /\.(json|xml|plist|pbxproj|xcconfig|entitlements|gradle|kts|properties|cfg|ini|conf|lockb|resolved|lockfile|snap|mk|cmake|storyboard|xib)$/i.test(
        ext,
      )
    ) {
      return `${dir}*${ext}`;
    }
    return `${dir}${baseName}`;
  }

  const suspectGroups = new Map<string, string[]>();
  for (const f of suspectSource) {
    const key = suspectKey(f);
    const list = suspectGroups.get(key);
    if (list) list.push(f);
    else suspectGroups.set(key, [f]);
  }
  const suspectLines = [...suspectGroups.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 50)
    .map(([key, list]) =>
      list.length === 1
        ? `  ${list[0]}`
        : `  ${key} (${list.length} files, e.g. ${list[0]})`,
    );

  const deadGlobs: string[] = [];
  if (configPath && existsSync(configPath)) {
    const localRaw = parseRawConfig(resolveConfigTarget(configPath));
    for (const field of ["exclude", "tests", "config", "source"] as const) {
      for (const pattern of localRaw[field] ?? []) {
        const re = globToRegExp(pattern);
        if (!tracked.some((f) => re.test(f))) {
          deadGlobs.push(`${field}: ${pattern}`);
        }
      }
    }
  }

  const out: string[] = [
    `[branchstat init] ${rootDir}`,
    `Tracked files: ${tracked.length}`,
    `Current classification: source=${counts.source} tests=${counts.tests} config=${counts.config} excluded=${counts.excluded}`,
    `Rollup hint: "${rollupHint}" (${dotScopedFiles} dot-scoped vs ${plainSourceFiles} plain source files)`,
    "",
    "Existing branchstat.json:",
    configPath && existsSync(configPath)
      ? readFileSync(configPath, "utf8").trimEnd()
      : "  (none)",
    ...(configPath && existsSync(configPath)
      ? [
          "",
          `Unmatched local globs (${deadGlobs.length} matching 0 tracked files):`,
          ...(deadGlobs.length > 0
            ? deadGlobs.map((g) => `  ${g}`)
            : ["  (none)"]),
        ]
      : []),
    "",
    "Parent branchstat.json candidates (for extends):",
    ...(parentConfigs.length > 0
      ? parentConfigs.map((p) => `  ${p}`)
      : ["  (none)"]),
    "",
    "Top directories:",
    ...topDirs,
    "",
    `Top extensions: ${topExts.join("  ")}`,
    "",
    `Suspect files currently classified as source (${suspectSource.length} across ${suspectGroups.size} patterns):`,
    ...(suspectLines.length === 0
      ? ["  (none)"]
      : [
          ...suspectLines,
          ...(suspectGroups.size > 50
            ? [`  … and ${suspectGroups.size - 50} more patterns`]
            : []),
        ]),
  ];
  console.log(out.join("\n"));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Render options — all resolved by the shell, which owns git and cloc.
// ---------------------------------------------------------------------------

// No fallback: `branchstat.sh` always passes these, and a default here would be
// a second source of truth for a number it already owns — silently divergent the
// day one side moves. Missing means the caller is not the shell, which is a bug
// in the caller, so it says so instead of guessing.
const num = (name: string) => {
  const v = Number(flags.get(name));
  if (!Number.isFinite(v)) {
    process.stderr.write(`branchstat.report: --${name} is required\n`);
    process.exit(2);
  }
  return v;
};

const render = opt("render") === "md" ? "md" : "text";
const title = opt("title");
const base = opt("base");
const range = opt("range");
const tip = opt("tip");
const stat = opt("stat");
/** "0" none, "16" bold/dim only, "256" the grey ramp. */
const colour = opt("colour") || "0";
/** Rows kept per level. A terminal caps them; a PR comment does not. */
const limit = num("limit");
/** How deep the rollup may go, and so the most stops the ramp could need. */
const maxdepth = num("maxdepth");
/** A file listing every path at the merge base, one per line. */
const baseTree = opt("base-tree");
if (baseTree === "") {
  process.stderr.write("branchstat.report: --base-tree is required\n");
  process.exit(2);
}

// ---------------------------------------------------------------------------
// Formatting primitives
// ---------------------------------------------------------------------------

// Colour names the bucket, never the sign: a "+" here is a size, not a verdict,
// so green-good / red-bad would assert something the tool cannot know. Padding
// is computed before wrapping, or the escapes skew the width.
const paint = (c: string, s: string) =>
  colour === "0" ? s : `\x1b[${c}m${s}\x1b[0m`;
const hue = (b: Bucket) => ({ source: "32", tests: "36", config: "33" })[b];

const sign = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
const rpad = (s: string, n: number) =>
  s + " ".repeat(Math.max(0, n - s.length));
const lpad = (s: string, n: number) =>
  " ".repeat(Math.max(0, n - s.length)) + s;

// Long paths keep their tail — the distinctive part is the filename, not the
// directory it sits in.
const elide = (s: string, n: number) =>
  s.length <= n ? s : `…${s.slice(s.length - n + 1)}`;

// ---------------------------------------------------------------------------
// The module rollup (`dot` or `dir`)
// ---------------------------------------------------------------------------

/**
 * Split a path into prefix + rollup segments according to `cfg.rollup`:
 * - `dot`: directory stays as prefix; filename dot-segments form the hierarchy
 *   (`Plane.tile.label.ts` → `Plane`, `Plane.tile`, `Plane.tile.label`).
 * - `dir`: path `/` segments form the hierarchy (`mobile/android/App.kt` →
 *   `mobile`, `mobile/android`, `mobile/android/App.kt`).
 *
 * @param path Repo-relative path of the changed file.
 */
function segs(path: string) {
  const parts = path.split("/");
  if (cfg.rollup === "dir") {
    return { pre: "", s: parts };
  }
  const dir = parts.slice(0, -1).join("/");
  let s = parts[parts.length - 1].split(".");
  if (s[0] === "") s = [`.${s[1]}`, ...s.slice(2)];
  if (s.length > 1) s = s.slice(0, -1);
  return { pre: dir === "" ? "" : `${dir}/`, s };
}

/**
 * Key identifying whether a file's module already existed at the merge base.
 * - `dot`: the dot-family (`dir/Plane` for `dir/Plane.tile.ts`), so adding a
 *   sibling file to an existing family still counts as growth of that module.
 * - `dir`: the file path itself — in directory-structured repos (flat `src/`,
 *   packages, component folders) each file is a module, so any newly created
 *   file is excluded from `net net` even when its parent directory existed.
 */
function moduleKey(path: string): string {
  if (cfg.rollup === "dir") return path;
  const { pre, s } = segs(path);
  return pre + s[0];
}

const sep = cfg.rollup === "dir" ? "/" : ".";

// A row keyed at level k: the first k+1 segments. In `dot` mode, a file with
// fewer segments keeps its own full stem, separating `Plane.ts` from
// `Plane.tile.ts` one level below the module they share.
const keyat = (row: FileRow, k: number) =>
  row.pre + row.s.slice(0, k + 1).join(sep);

const totals = (rows: FileRow[]): Totals => ({
  a: rows.reduce((t, x) => t + x.a, 0),
  m: rows.reduce((t, x) => t + x.m, 0),
  r: rows.reduce((t, x) => t + x.r, 0),
  n: rows.reduce((t, x) => t + x.n, 0),
  c: rows.reduce((t, x) => t + x.c, 0),
});

/**
 * Group rows by their key at one level of the rollup. Entries rank like files,
 * by lines touched, ties broken by key so the output is deterministic.
 *
 * @param rows The rows to split.
 * @param k The rollup level: how many segments the key consumes.
 */
function entries(rows: FileRow[], k: number): Entry[] {
  const byKey = new Map<string, FileRow[]>();
  for (const row of rows) {
    const key = keyat(row, k);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(row);
    else byKey.set(key, [row]);
  }
  return [...byKey]
    .map(([key, rs]) => ({ key, rows: rs, ...totals(rs) }))
    .sort((x, y) => y.c - x.c || x.key.localeCompare(y.key));
}

/**
 * How far down a chain of one-child groups the rollup should skip.
 *
 * A level that splits nothing is not a level. `Plane.tile` holding only
 * `Plane.tile.label` printed the same four numbers twice, one indent apart, to
 * say a single thing — so a chain collapses onto its last link and one row
 * names that one. In `dir` mode, the same rule collapses intermediate empty
 * directories like `mobile/android/app/src/main/java/dev/pmndre/pine`.
 *
 * @param rows The rows of the group being descended into.
 * @param k The level the group was keyed at.
 */
function deepest(rows: FileRow[], k: number): number {
  const here = keyat(rows[0], k);
  if (keyat(rows[0], k + 1) === here) return k;
  const next = new Set(rows.map((row) => keyat(row, k + 1)));
  return next.size === 1 ? deepest(rows, k + 1) : k;
}

/**
 * The rollup, one level per segment, as deep as the names go.
 *
 * @param rows The rows to lay out.
 * @param k The rollup level to key them at.
 * @param d Indentation depth, and so the ramp stop, of the rows emitted here.
 * @param parent Key of the enclosing group, or null at the top.
 */
function tree(
  rows: FileRow[],
  k: number,
  d: number,
  parent: string | null,
): Node[] {
  const es = entries(rows, k);
  const out = es.slice(0, limit).flatMap((e) => node(e, k, d, parent));
  if (es.length > limit) out.push({ t: "x", n: es.length - limit, d });
  return out;
}

/**
 * One entry of a rollup level: the row it stands for, the rows it lists, or the
 * header plus everything below it.
 *
 * @param e The entry to lay out.
 * @param k The rollup level it was keyed at.
 * @param d Indentation depth of the rows emitted here.
 * @param parent Key of the enclosing group, or null at the top.
 */
function node(e: Entry, k: number, d: number, parent: string | null): Node[] {
  if (e.rows.length === 1) return [{ t: "f", row: e.rows[0], d }];
  if (e.key === parent || d >= maxdepth) {
    const out: Node[] = e.rows
      .slice(0, limit)
      .map((row) => ({ t: "f" as const, row, d }));
    if (e.rows.length > limit)
      out.push({ t: "x", n: e.rows.length - limit, d });
    return out;
  }
  const kk = deepest(e.rows, k);
  const key = keyat(e.rows[0], kk);
  return [{ t: "g", e: { ...e, key }, d }, ...tree(e.rows, kk + 1, d + 1, key)];
}

// ---------------------------------------------------------------------------
// Painting the rollup
// ---------------------------------------------------------------------------

/** Eighth blocks, U+258F up to U+2588 — a bar reads below one whole column. */
const EIGHTHS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"];
const BAR_COLUMNS = 8;

function bar(c: number, total: number) {
  if (total <= 0 || c <= 0) return "";
  const eighths = Math.max(1, Math.round((c / total) * BAR_COLUMNS * 8));
  const rest = eighths % 8;
  return (
    "█".repeat(Math.floor(eighths / 8)) + (rest > 0 ? EIGHTHS[rest - 1] : "")
  );
}

function txRow(
  name: string,
  d: number,
  t: Totals,
  share: string,
  nameC: string,
  numC: string,
  netC: string,
) {
  const i = "  ".repeat(d + 1);
  return (
    paint(nameC, rpad(i + elide(name, 34 - i.length), 36) + rpad(share, 9)) +
    paint(numC, lpad(`+${t.a}`, 8) + lpad(`~${t.m}`, 8) + lpad(`-${t.r}`, 8)) +
    paint(netC, lpad(sign(t.n), 9))
  );
}

function weight(d: number, span: number) {
  const i = Math.min(d, span);
  const n = span < 1 ? 1 : span;
  if (colour !== "256") return i === 0 ? "1" : "2";
  if (i === 0) return "1;38;5;255";
  return `38;5;${255 - Math.round((i * 8) / n)}`;
}

function txNode(node: Node, span: number, total: number) {
  if (node.t === "x")
    return paint("2", `${"  ".repeat(node.d + 2)}… and ${node.n} more`);
  const w = weight(node.d, span);
  const [name, t] =
    node.t === "f" ? [node.row.f, node.row] : [node.e.key, node.e];
  return txRow(name, node.d + 1, t, bar(t.c, total), w, w, w);
}

const txGroup = (g: Group) =>
  txRow(
    `${g.b} · ${g.c} lines touched`,
    0,
    g,
    "",
    hue(g.b),
    "2",
    `1;${hue(g.b)}`,
  );

// ---------------------------------------------------------------------------
// The numbers
// ---------------------------------------------------------------------------

const diff = JSON.parse(stdin) as ClocDiff;
const A = diff.added ?? {};
const M = diff.modified ?? {};
const R = diff.removed ?? {};

/**
 * Sum a cloc section's code lines into the three buckets.
 *
 * @param sec The section to tally, or undefined when cloc omitted it.
 */
function tally(sec: ClocSection | undefined) {
  const t = { source: 0, tests: 0, config: 0 };
  for (const [path, v] of Object.entries(sec ?? {})) {
    if (isExcluded(path)) continue;
    t[bucketOf(path)] += v?.code ?? 0;
  }
  return t;
}

const tAdded = tally(diff.added);
const tMod = tally(diff.modified);
const tRem = tally(diff.removed);

function lineClass(k: "comment" | "blank") {
  return {
    a: diff.SUM?.added?.[k] ?? 0,
    m: diff.SUM?.modified?.[k] ?? 0,
    r: diff.SUM?.removed?.[k] ?? 0,
  };
}

const comments = lineClass("comment");
const blanks = lineClass("blank");

// The modules the base already had, keyed the way the rollup keys modules.
const baseModules = new Set(
  readFileSync(baseTree, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map(moduleKey),
);

const paths = [
  ...new Set([...Object.keys(A), ...Object.keys(M), ...Object.keys(R)]),
].filter((f) => !isExcluded(f));

const files = paths
  .map((f) => {
    const a = A[f]?.code ?? 0;
    const m = M[f]?.code ?? 0;
    const r = R[f]?.code ?? 0;
    const sg = segs(f);
    const fresh = !baseModules.has(moduleKey(f));
    return { f, b: bucketOf(f), a, m, r, n: a - r, c: a + m + r, fresh, ...sg };
  })
  .filter((row) => row.c > 0)
  .sort((x, y) => y.c - x.c || x.f.localeCompare(y.f));

const netnet = (b: Bucket) =>
  files
    .filter((row) => row.b === b && !row.fresh)
    .reduce((t, row) => t + row.n, 0);

const groups = (["source", "tests", "config"] as const)
  .map((b) => {
    const rows = files.filter((row) => row.b === b);
    return { b, rows, ...totals(rows) };
  })
  .filter((g) => g.rows.length > 0);

// ---------------------------------------------------------------------------
// The concentration sentence
// ---------------------------------------------------------------------------

function concentration() {
  const src = files.filter((row) => row.b === "source");
  if (src.length === 0) return `${files.length} files, none of them source`;
  const churn = src.reduce((t, row) => t + row.c, 0);
  const mods = entries(src, 0);
  const share = (n: number) => (churn > 0 ? Math.round((100 * n) / churn) : 0);
  const modshare = share(mods[0]?.c ?? 0);
  const heaviest = mods[0].rows.length === 1 ? mods[0].rows[0].f : mods[0].key;
  if (mods.length > 1 && modshare >= 40)
    return `${heaviest} carries ${modshare}% of the ${churn} source lines touched`;
  if (src.length <= 3)
    return `${src.length} source file${src.length === 1 ? "" : "s"} of ${files.length} touched`;
  const fileshare = share(src.slice(0, 3).reduce((t, row) => t + row.c, 0));
  return `${churn} source lines touched across ${mods.length} modules — the 3 heaviest files carry ${fileshare}%`;
}

// ---------------------------------------------------------------------------
// The two halves of the report, built once
// ---------------------------------------------------------------------------

const head = `  ${rpad("", 10)}${lpad("added", 10)}${lpad("modified", 10)}${lpad("removed", 10)}${lpad("net", 11)}${lpad("net net", 11)}`;
const summary = [
  paint("2", head),
  ...(["source", "tests", "config"] as const).map((b) => {
    const h = hue(b);
    const [a, m, r] = [tAdded[b], tMod[b], tRem[b]];
    return (
      paint(h, `  ${rpad(b, 10)}`) +
      paint("2", lpad(`+${a}`, 10) + lpad(`~${m}`, 10) + lpad(`-${r}`, 10)) +
      paint(`1;${h}`, lpad(sign(a - r), 11)) +
      paint(h, lpad(sign(netnet(b)), 11))
    );
  }),
  ...(
    [
      ["comments", comments],
      ["blanks", blanks],
    ] as const
  ).map(([label, c]) =>
    paint(
      "2",
      `  ${rpad(label, 10)}${lpad(`+${c.a}`, 10)}${lpad(`~${c.m}`, 10)}${lpad(`-${c.r}`, 10)}`,
    ),
  ),
];

const sections = groups.map((g) => ({ g, ns: tree(g.rows, 0, 0, null) }));
const span = Math.max(0, ...sections.flatMap((s) => s.ns.map((n) => n.d)));
const detail = sections.flatMap(({ g, ns }) => [
  "",
  txGroup(g),
  ...ns.map((n) => txNode(n, span, g.c)),
]);

const perModule =
  groups.length === 0
    ? ["_cloc recognised none of the changed files — no per-module breakdown._"]
    : [
        `<details><summary>Per module — ${concentration()}</summary>`,
        "",
        "```text",
        ...detail.slice(1),
        "```",
        "",
        "</details>",
      ];

const netnetUnit = cfg.rollup === "dir" ? "files" : "modules";

const out =
  render === "md"
    ? [
        title,
        "",
        `**${sign(tAdded.source - tRem.source)} net lines of source** (${sign(netnet("source"))} net net, new ${netnetUnit} left out) · tests ${sign(tAdded.tests - tRem.tests)} · config ${sign(tAdded.config - tRem.config)}`,
        "",
        `\`${base}\` → \`${tip}\` · ${stat}`,
        "",
        "```text",
        ...summary,
        "```",
        "",
        ...perModule,
        "",
        `<sub>The total above is the whole diff, as GitHub counts it. The breakdown below it excludes lockfiles, prose, generated code and assets, and counts code lines only — so it is smaller, and deliberately. Tests and config are counted but bucketed apart, so the source net answers "how much product code did this branch add". The net net leaves out the ${netnetUnit} the branch created, so it answers how much the existing ones grew.</sub>`,
      ]
    : [
        `vs ${base} (${range})`,
        paint("2", ` ${stat}`),
        "",
        ...summary,
        "",
        paint("2", `  ${concentration()}`),
        ...detail,
      ];

console.log(out.join("\n"));
