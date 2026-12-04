// The programs the reel commands run, found the same way by the command that
// uses one and by reel-doctor, which reports on them.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** Where Blender lives on a Mac when it is not on PATH. */
const MAC_BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender";

/** The oldest Node whose own type stripping runs the commands unflagged. */
export const MINIMUM_NODE = [22, 18];

/**
 * Finds a program on PATH.
 *
 * @param name The program's name.
 */
export function onPath(name: string) {
  const found = spawnSync("sh", ["-c", `command -v ${name}`], {
    encoding: "utf8",
  });
  return found.status === 0 ? found.stdout.trim() : undefined;
}

/**
 * Finds the Blender to run: the one given, else BLENDER, else PATH's, else
 * the Mac application.
 *
 * @param given The --blender option, when present.
 */
export function blenderPath(given?: string) {
  if (given ?? process.env.BLENDER) return given ?? process.env.BLENDER;
  return (
    onPath("blender") ?? (existsSync(MAC_BLENDER) ? MAC_BLENDER : undefined)
  );
}

/**
 * Asks a program for its version: the first line it prints, or nothing when
 * it cannot be run.
 *
 * @param program The program.
 * @param flag The flag that makes it print its version.
 */
export function versionOf(program: string, flag: string) {
  const result = spawnSync(program, [flag], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error || result.status !== 0) return undefined;
  return result.stdout.split("\n")[0].trim() || undefined;
}
