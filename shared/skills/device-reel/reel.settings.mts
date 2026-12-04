// The user's settings for every film, kept in one file: ~/.agents/reel.json,
// or the file REEL_CONFIG names.
//
//   { "looks": ["<folder or URL>", ...], "scripts": "<folder>" }
//
// `looks` lists further look sources, searched in that order; `scripts` is
// the folder of an external scripts archive. reel-config writes the file;
// REEL_LOOKS and REEL_SCRIPTS override it for one run.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { isObject, UsageError } from "./reel.cli.mts";

/** The settings file's content. */
export type Config = { looks: string[]; scripts?: string };

/**
 * Tells a web address from a folder path.
 *
 * @param entry A look source or a look, as written.
 */
export function isUrl(entry: string) {
  return /^https?:\/\//i.test(entry);
}

/** The settings file's path. */
export function configPath() {
  return resolve(
    process.env.REEL_CONFIG || join(homedir(), ".agents", "reel.json"),
  );
}

/** Where fetched looks are kept: looks/.cache beside the settings file. */
export function cacheFolder() {
  return join(dirname(configPath()), "looks", ".cache");
}

/**
 * The private look folders: those REEL_LOOKS names, else looks/ beside the
 * settings file.
 */
export function privateFolders() {
  // An empty REEL_LOOKS is no folder at all, as when it is unset.
  const named = (process.env.REEL_LOOKS ?? "")
    .split(delimiter)
    .filter((path) => path !== "")
    .map((path) => resolve(path));
  return named.length > 0
    ? { folders: named, named: true }
    : { folders: [join(dirname(configPath()), "looks")], named: false };
}

/** Reads the settings file. A missing file is an empty configuration. */
export function readConfig(): Config {
  const path = configPath();
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { looks: [] };
    }
    throw new UsageError(`cannot read ${path}: ${(error as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new UsageError(`${path}: not JSON: ${(error as Error).message}`);
  }
  if (!isObject(data)) throw new UsageError(`${path}: expected an object`);
  const { looks = [], scripts } = data;
  if (
    !Array.isArray(looks) ||
    !looks.every((look) => typeof look === "string")
  ) {
    throw new UsageError(`${path}: looks: expected a list of folders and URLs`);
  }
  if (scripts !== undefined && typeof scripts !== "string") {
    throw new UsageError(`${path}: scripts: expected a folder path`);
  }
  return { looks, ...(scripts === undefined ? {} : { scripts }) };
}

/**
 * Writes the settings file, whole, in place of the previous one.
 *
 * @param config The settings.
 */
export function writeConfig(config: Config) {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.partial`;
  writeFileSync(partial, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(partial, path);
}

/**
 * The look sources the settings add: those of the file, unless REEL_LOOKS
 * stands in for them.
 */
export function configuredLooks() {
  return privateFolders().named ? [] : readConfig().looks;
}

/**
 * The scripts archive in effect and where the setting comes from:
 * REEL_SCRIPTS, else the settings file.
 */
export function scriptsFolder() {
  if (process.env.REEL_SCRIPTS) {
    return { folder: resolve(process.env.REEL_SCRIPTS), from: "REEL_SCRIPTS" };
  }
  const { scripts } = readConfig();
  return scripts ? { folder: scripts, from: configPath() } : undefined;
}
