// reel-doctor: is this machine ready to make a film? One line per item,
// tab-separated: a status, the item, a detail.
//
//   ok       the item is there
//   missing  the item is needed and is not there: exit 1
//   absent   the item is optional and is not there
//
// Items: node, blender (BLENDER honoured), ffmpeg, look (at least one look in
// a readable source), scripts (the optional external archive), and one
// `source <name>` per look source. `--json` prints one document,
// {"ok": <boolean>, "items": [{"status", "item", "detail"}]}. Exit 0 when
// nothing is missing, 1 otherwise. What to do about each: "0. Setup" in this
// skill's SKILL.md.
import { statSync } from "node:fs";
import { main, text } from "./reel.cli.mts";
import { scriptsFolder } from "./reel.settings.mts";
import { lookSources } from "./reel.look-sources.mts";
import { blenderPath, MINIMUM_NODE, onPath, versionOf } from "./reel.tools.mts";

const HELP = `Usage: reel-doctor [--brief <brief.json>] [--json]

Report whether this machine is ready to make a film: Node, Blender, ffmpeg,
a usable look, each look source, and the optional scripts archive.

  --brief <file>  the film whose own looks/ to include (default: brief.json)
  --json          print one JSON document instead of one line per item`;

type Item = {
  status: "ok" | "missing" | "absent";
  item: string;
  detail: string;
};

/**
 * Examines the machine, item by item.
 *
 * @param briefPath The film's brief.json; it need not exist.
 */
function examine(briefPath: string) {
  const items: Item[] = [];

  const [major, minor] = process.versions.node.split(".").map(Number);
  const recent =
    major > MINIMUM_NODE[0] ||
    (major === MINIMUM_NODE[0] && minor >= MINIMUM_NODE[1]);
  items.push({
    status: recent ? "ok" : "missing",
    item: "node",
    detail: `${process.version}, ${MINIMUM_NODE.join(".")} or later is needed`,
  });

  const blender = blenderPath();
  const blenderVersion = blender && versionOf(blender, "--version");
  items.push(
    blender && blenderVersion
      ? {
          status: "ok",
          item: "blender",
          detail: `${blender} (${blenderVersion})`,
        }
      : {
          status: "missing",
          item: "blender",
          detail: blender
            ? `${blender} does not run: set BLENDER to the Blender executable`
            : "install Blender, then put blender on PATH or set BLENDER to its executable",
        },
  );

  const ffmpeg = onPath("ffmpeg");
  const ffmpegVersion = ffmpeg && versionOf(ffmpeg, "-version");
  items.push(
    ffmpeg && ffmpegVersion
      ? { status: "ok", item: "ffmpeg", detail: `${ffmpeg} (${ffmpegVersion})` }
      : {
          status: "missing",
          item: "ffmpeg",
          detail: "install ffmpeg and put it on PATH",
        },
  );

  const sources = lookSources(briefPath);
  const looks = [...new Set(sources.flatMap((source) => source.looks))];
  items.push(
    looks.length > 0
      ? { status: "ok", item: "look", detail: looks.sort().join(", ") }
      : {
          status: "missing",
          item: "look",
          detail:
            "no look in any source: add one with reel-looks add <url>, link a folder of looks with reel-config add looks <folder>, or write one from looks/TEMPLATE.md",
        },
  );
  for (const source of sources) {
    items.push({
      status: source.unreadable ? "missing" : "ok",
      item: `source ${source.name}`,
      detail: `${source.folder}: ${source.unreadable ?? `${source.looks.length} looks`}`,
    });
  }

  const scripts = scriptsFolder();
  if (!scripts) {
    items.push({
      status: "absent",
      item: "scripts",
      detail:
        "no external scripts archive set: optional, reel-config set scripts <folder>",
    });
  } else {
    const there = statSync(scripts.folder, { throwIfNoEntry: false });
    items.push({
      status: there?.isDirectory() ? "ok" : "missing",
      item: "scripts",
      detail: `${scripts.folder}${there?.isDirectory() ? "" : ": no such folder"} (from ${scripts.from})`,
    });
  }
  return items;
}

await main(
  {
    name: "reel-doctor",
    help: HELP,
    options: {
      brief: { type: "string", default: "brief.json" },
      json: { type: "boolean" },
    },
  },
  (values) => {
    const items = examine(text(values, "brief")!);
    const ok = items.every((item) => item.status !== "missing");
    if (values.json) {
      console.log(JSON.stringify({ ok, items }, null, 2));
    } else {
      for (const item of items) {
        console.log(`${item.status}\t${item.item}\t${item.detail}`);
      }
    }
    process.exitCode = ok ? 0 : 1;
  },
);
