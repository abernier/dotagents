// The cut list and the frames of a shot on disk, for the commands that read a
// film. The layout they assume is in "The film on disk", in this skill's
// SKILL.md.
import { type Dirent, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { isObject, readJson, ReelError, UsageError } from "./reel.cli.mts";

/** A shot's folder name under shots/. */
const SHOT_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The frame extensions each stage of a shot holds. */
export const STAGE_EXTENSIONS = {
  edit: [".jpg", ".jpeg", ".png"],
  graded: [".png"],
};

/** A stage of a shot whose frames an image tool can read. */
export type Stage = keyof typeof STAGE_EXTENSIONS;

/**
 * Reads and checks a cut list: the single source of the film's order and of
 * each shot's length.
 *
 * @param path The cuts.json file.
 */
export function readCuts(path: string) {
  const data = readJson(path);
  const problems: string[] = [];
  const shots: { name: string; frames: number }[] = [];
  const fps = isObject(data) ? data.fps : undefined;
  if (typeof fps !== "number" || !(fps > 0)) {
    problems.push("fps: expected a number above 0");
  }
  const list = isObject(data) ? data.shots : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    problems.push("shots: expected a list of at least one shot");
  } else {
    list.forEach((shot: unknown, at) => {
      const name = isObject(shot) ? shot.name : undefined;
      const frames = isObject(shot) ? shot.frames : undefined;
      if (typeof name !== "string" || !SHOT_NAME.test(name)) {
        problems.push(
          `shots.${at}.name: expected lower case letters, digits and hyphens`,
        );
      } else if (shots.some((earlier) => earlier.name === name)) {
        problems.push(
          `shots.${at}.name: a shot appears once in the film, repeated: ${name}`,
        );
      }
      if (
        typeof frames !== "number" ||
        !Number.isInteger(frames) ||
        frames < 1
      ) {
        problems.push(`shots.${at}.frames: expected a whole number above 0`);
      }
      shots.push({ name: String(name), frames: Number(frames) });
    });
  }
  if (problems.length > 0) {
    throw new UsageError(`${path}:\n${problems.join("\n")}`);
  }
  return { fps: fps as number, shots };
}

/** A parsed cut list. */
export type Cuts = ReturnType<typeof readCuts>;

/**
 * The shots folder of a film: the one given, else `shots` beside the cut list.
 *
 * @param cutsPath The cuts.json file.
 * @param given The --shots option, when present.
 */
export function shotsDirectory(cutsPath: string, given: string | undefined) {
  return resolve(given ?? join(dirname(cutsPath), "shots"));
}

/**
 * Lists the frames in a folder, in order: the non-empty, visible files with
 * one of the extensions. A missing folder holds no frame.
 *
 * @param directory The folder.
 * @param extensions The extensions that count, lower case, with their dot.
 */
export function framesIn(directory: string, extensions: string[]) {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  return names
    .filter(
      (name) =>
        !name.startsWith(".") &&
        extensions.includes(extname(name).toLowerCase()),
    )
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => join(directory, name))
    .filter((path) => {
      // An empty file is a frame whose writer died: it does not count.
      const stat = statSync(path, { throwIfNoEntry: false });
      return stat !== undefined && stat.isFile() && stat.size > 0;
    });
}

/**
 * The folders holding one shot's frames at one stage: the stage's folder, or,
 * for the footage of a shot that shows several screens, one folder per
 * screen inside it.
 *
 * @param directory The shot's folder for that stage.
 * @param stage The stage.
 */
function frameFolders(directory: string, stage: Stage) {
  if (stage === "edit") {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      // A missing folder is reported below, as a shot without frames.
    }
    const screens = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
    if (screens.length > 0) {
      return screens.map((screen) => ({
        screen,
        directory: join(directory, screen),
      }));
    }
  }
  return [{ screen: undefined, directory }];
}

/**
 * Gathers the film's frames at one stage, in film order: one entry per shot,
 * or per screen of a shot for footage, each refused unless it holds exactly
 * the frames the cut list gives the shot.
 *
 * @param cuts The cut list.
 * @param shots The shots folder.
 * @param stage The stage to read.
 */
export function filmFrames(cuts: Cuts, shots: string, stage: Stage, step = 1) {
  const film = cuts.shots.flatMap((shot) =>
    frameFolders(join(shots, shot.name, stage), stage).map((folder) => ({
      name: folder.screen ? `${shot.name}/${folder.screen}` : shot.name,
      frames: Math.ceil(shot.frames / step),
      directory: folder.directory,
      files: framesIn(folder.directory, STAGE_EXTENSIONS[stage]),
    })),
  );
  const wrong = film.filter((shot) => shot.files.length !== shot.frames);
  if (wrong.length > 0) {
    const stepNote = step > 1 ? ` (step ${step})` : "";
    const lines = wrong.map(
      (shot) =>
        `${shot.name}: ${shot.files.length} of ${shot.frames} ${stage} frames${stepNote} in ${shot.directory}`,
    );
    throw new ReelError(
      `the film is incomplete, render or cut these shots again:\n${lines.join("\n")}`,
    );
  }
  return film;
}
