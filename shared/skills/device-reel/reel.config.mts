// reel-config: read and change the user's settings for every film, the file
// reel.settings.mts describes, so that nobody edits its JSON by hand.
//
//   reel-config show
//   reel-config add looks <folder or URL>
//   reel-config remove looks <folder or URL>
//   reel-config set scripts <folder>
//   reel-config unset scripts
//
// A folder must exist when it is written, and is stored as an absolute path;
// a look source that is an address is fetched with `reel-looks add`. Exit 0
// when done, 125 when the value is refused or the file cannot be read.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { main, UsageError } from "./reel.cli.mts";
import {
  cacheFolder,
  configPath,
  isUrl,
  privateFolders,
  readConfig,
  scriptsFolder,
  writeConfig,
} from "./reel.settings.mts";

const HELP = `Usage: reel-config show
       reel-config add looks <folder or URL>
       reel-config remove looks <folder or URL>
       reel-config set scripts <folder>
       reel-config unset scripts

Read and change the settings every film shares: further look sources, and
the folder of an external scripts archive.

  show   print the settings file's path and content, and what is in effect
         once REEL_LOOKS and REEL_SCRIPTS are applied`;

/**
 * Checks a folder to be written to the settings: it exists, and is stored
 * absolute.
 *
 * @param path The folder as typed.
 */
function existingFolder(path: string) {
  const folder = resolve(path);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UsageError(`no folder at ${folder}`);
  }
  return folder;
}

await main(
  { name: "reel-config", help: HELP, options: {} },
  (_values, [action, key, value]) => {
    const config = readConfig();
    const on = (expected: string) => {
      if (key !== expected) {
        throw new UsageError(`${action}: expected ${expected}, got ${key}`);
      }
      if (action !== "unset" && value === undefined) {
        throw new UsageError(`${action} ${key}: expected a value`);
      }
    };

    if (action === "show") {
      console.log(
        JSON.stringify(
          {
            file: configPath(),
            config,
            effective: {
              private_looks: privateFolders().folders,
              fetched_looks: cacheFolder(),
              scripts: scriptsFolder()?.folder ?? null,
            },
          },
          null,
          2,
        ),
      );
      return;
    }
    if (action === "add") {
      on("looks");
      const entry = isUrl(value) ? value : existingFolder(value);
      if (!config.looks.includes(entry)) config.looks.push(entry);
    } else if (action === "remove") {
      on("looks");
      const entry = isUrl(value) ? value : resolve(value);
      if (!config.looks.includes(entry)) {
        throw new UsageError(`remove looks: ${entry} is not in the settings`);
      }
      config.looks = config.looks.filter((look) => look !== entry);
    } else if (action === "set") {
      on("scripts");
      config.scripts = existingFolder(value);
    } else if (action === "unset") {
      on("scripts");
      delete config.scripts;
    } else {
      throw new UsageError(
        `expected show, add, remove, set or unset, got ${action ?? "nothing"}; see --help`,
      );
    }
    writeConfig(config);
    console.log(`${configPath()}: ${JSON.stringify(config)}`);
  },
);
