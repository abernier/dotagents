// reel-brief-check: is the film's brief complete? Prints every field that is
// missing or malformed, one per line. Exit 0 when the brief is complete, 1
// when it is not, 125 when the brief cannot be read. The fields and what each
// is for: "1. Brief" in this skill's SKILL.md, and brief.example.json beside it.
//
// The brief's look, a name or the web address of a fetched look, is searched
// in the look sources: their order is in the header of reel.look-sources.mts. A look
// found in several sources is taken from the first, and a note names the
// others; a source that cannot be used is named in a note too.
// `reel-brief-check --looks` lists every look of every source instead.
import { join } from "node:path";
import { cameraProfileSlugs } from "./reel.cameras.mts";
import { isObject, main, readJson } from "./reel.cli.mts";
import { validateLightingField } from "./reel.lighting.mts";
import { isUrl } from "./reel.settings.mts";
import { findLook, listLooks, sourceLine } from "./reel.look-sources.mts";

const HELP = `Usage: reel-brief-check [brief.json] [--looks]

Check a film's brief: every required field present, the engines allowed
values, and the look found in one of the look sources.

  --looks   list every look available to this film instead, with its source and file`;

const ENGINES = ["eevee", "cycles"];
const DECISIONS = ["approved", "neutralised"];

/**
 * Collects what a brief lacks, field by field.
 */
function checker() {
  const problems: string[] = [];

  /** Reads a field that must be non-empty text. */
  const text = (parent: Record<string, unknown>, key: string, path: string) => {
    const value = parent[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    problems.push(`${path}: expected text`);
    return undefined;
  };

  /** Reads a field that must be one of a few words. */
  const oneOf = (
    parent: Record<string, unknown>,
    key: string,
    path: string,
    words: string[],
  ) => {
    if (!words.includes(parent[key] as string)) {
      problems.push(`${path}: expected ${words.join(" or ")}`);
    }
  };

  /** Reads a field that must be a number above zero. */
  const positive = (
    parent: Record<string, unknown>,
    key: string,
    path: string,
  ) => {
    const value = parent[key];
    if (typeof value !== "number" || !(value > 0)) {
      problems.push(`${path}: expected a number above 0`);
    }
  };

  /** Reads a field that must be an object, and checks inside it. */
  const object = (
    parent: Record<string, unknown>,
    key: string,
    path: string,
    inside: (value: Record<string, unknown>, path: string) => void,
  ) => {
    const value = parent[key];
    if (isObject(value)) inside(value, path);
    else problems.push(`${path}: expected an object`);
  };

  /** Reads a field that must be a list, and checks each of its items. */
  const list = (
    parent: Record<string, unknown>,
    key: string,
    path: string,
    minimum: number,
    item: (value: unknown, path: string) => void,
  ) => {
    const value = parent[key];
    if (!Array.isArray(value) || value.length < minimum) {
      problems.push(
        `${path}: expected a list${minimum > 0 ? ` of at least ${minimum}` : ""}`,
      );
      return;
    }
    value.forEach((entry: unknown, at) => item(entry, `${path}.${at}`));
  };

  /** Checks a list item that must be an object with these text fields. */
  const record =
    (...keys: string[]) =>
    (value: unknown, path: string) => {
      if (!isObject(value)) {
        problems.push(`${path}: expected an object`);
        return;
      }
      for (const key of keys) text(value, key, `${path}.${key}`);
    };

  /** Checks a list item that must be non-empty text. */
  const textItem = (value: unknown, path: string) => {
    if (typeof value !== "string" || value.trim() === "") {
      problems.push(`${path}: expected text`);
    }
  };

  return { problems, text, oneOf, positive, object, list, record, textItem };
}

/**
 * Checks a brief: what it lacks, and what is worth knowing about its look.
 *
 * @param path The brief.json file.
 */
function check(path: string) {
  const brief = readJson(path);
  const c = checker();
  const notes: string[] = [];
  if (!isObject(brief)) return { problems: ["expected an object"], notes };

  c.text(brief, "title", "title");
  const output = c.text(brief, "output", "output");
  if (output && !/^[a-z0-9][a-z0-9._-]*$/i.test(output)) {
    c.problems.push("output: expected a file name without its extension");
  }
  c.list(
    brief,
    "devices",
    "devices",
    1,
    c.record("name", "model", "colour", "wallpaper"),
  );
  c.list(brief, "story", "story", 1, c.record("beat", "action", "device"));
  c.positive(brief, "duration_seconds", "duration_seconds");
  c.object(brief, "engine", "engine", (engine, at) => {
    c.oneOf(engine, "draft", `${at}.draft`, ENGINES);
    c.oneOf(engine, "final", `${at}.final`, ENGINES);
  });
  const look = c.text(brief, "look", "look");
  c.object(brief, "fidelity", "fidelity", (fidelity, at) => {
    for (const key of ["real", "reproduced", "elide"]) {
      c.list(fidelity, key, `${at}.${key}`, 0, c.textItem);
    }
  });
  c.list(brief, "privacy", "privacy", 0, (item, at) => {
    c.record("item")(item, at);
    if (isObject(item)) c.oneOf(item, "decision", `${at}.decision`, DECISIONS);
  });
  c.object(brief, "delivery", "delivery", (delivery, at) => {
    const resolution = delivery.resolution;
    const whole = (value: unknown) =>
      Number.isInteger(value) && Number(value) > 0;
    if (
      !Array.isArray(resolution) ||
      resolution.length !== 2 ||
      !resolution.every(whole)
    ) {
      c.problems.push(`${at}.resolution: expected [width, height] in pixels`);
    }
    c.positive(delivery, "fps", `${at}.fps`);
    for (const key of ["sound", "end_card"]) {
      if (delivery[key] !== false) c.text(delivery, key, `${at}.${key}`);
    }
  });
  c.list(brief, "credits", "credits", 0, (credit, at) => {
    c.record("asset")(credit, at);
    if (!isObject(credit)) return;
    for (const key of ["author", "licence"]) {
      if (credit[key] !== undefined) c.text(credit, key, `${at}.${key}`);
    }
  });
  if (brief.reel_scripts !== undefined) {
    c.text(brief, "reel_scripts", "reel_scripts");
  }
  if (brief.camera !== undefined) {
    const slugs = cameraProfileSlugs();
    if (typeof brief.camera !== "string") {
      c.problems.push(`camera: expected text (none or ${slugs.join(", ")})`);
    } else {
      const trimmed = brief.camera.trim();
      if (
        trimmed !== "" &&
        trimmed.toLowerCase() !== "none" &&
        !slugs.includes(trimmed)
      ) {
        c.problems.push(
          `camera: unknown profile ${trimmed}; expected none or ${slugs.join(", ")}`,
        );
      }
    }
  }
  if (brief.lighting !== undefined) {
    c.problems.push(...validateLightingField(brief.lighting, "lighting"));
  }

  // Each beat happens on a device the brief lists.
  const names = (key: string, field: string) =>
    Array.isArray(brief[key])
      ? brief[key].map((entry: unknown) =>
          isObject(entry) ? entry[field] : undefined,
        )
      : undefined;
  const devices = names("devices", "name");
  names("story", "device")?.forEach((device, at) => {
    if (devices && typeof device === "string" && !devices.includes(device)) {
      c.problems.push(`story.${at}.device: no device named ${device}`);
    }
  });

  if (look) {
    const { sources, name, found, shadowed, unreadable } = findLook(path, look);
    if (!found) {
      c.problems.push(
        isUrl(look)
          ? `look: ${look} is not fetched yet, run: reel-looks add ${look}`
          : `look: no look named ${look}; searched, in order:`,
        ...(isUrl(look)
          ? []
          : sources.map((source) => `  ${sourceLine(source)}`)),
      );
    } else {
      const file = (folder: string) => join(folder, `${name}.md`);
      if (shadowed.length > 0) {
        const others = shadowed.map(
          (source) => `${source.name} (${file(source.folder)})`,
        );
        notes.push(
          `look ${name} is taken from ${found.name} (${file(found.folder)}), which shadows ${others.join(", ")}`,
        );
      }
      for (const source of unreadable) {
        notes.push(
          `look source ${source.name} (${source.folder}) is ${source.unreadable}`,
        );
      }
    }
  }
  return { problems: c.problems, notes };
}

await main(
  {
    name: "reel-brief-check",
    help: HELP,
    options: { looks: { type: "boolean" } },
  },
  (values, positionals) => {
    const briefPath = positionals[0] ?? "brief.json";
    if (values.looks) return listLooks(briefPath);
    const { problems, notes } = check(briefPath);
    if (problems.length === 0) {
      console.log(`${briefPath}: complete`);
    } else {
      console.log(`${briefPath}: incomplete, fill these in:`);
      for (const line of problems) console.log(`  ${line}`);
      process.exitCode = 1;
    }
    for (const note of notes) console.log(`note: ${note}`);
  },
);
