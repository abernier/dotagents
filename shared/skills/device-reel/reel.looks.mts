// reel-looks: see the looks available, and fetch one from a web address.
//
//   reel-looks list [--brief <brief.json>]
//   reel-looks add <url> [--name <name>]
//   reel-looks add --from-file <file> --url <url> --name <name>
//   reel-looks refresh [<name>]
//
// A fetched look is kept in looks/.cache beside the settings file, with a
// sidecar recording its address, and is searched as the source `url`. Its
// content is prose for the agent to read: nothing here runs or interprets it.
//
// `add` takes a public http(s) address answering with text of a page or two.
// Exit 0 when the look is stored; 3 when the address is protected (HTTP 401
// or 403, or a web page in place of the document), with the way to add it
// through the session's own access; 1 for any other refusal (too large, not
// text, an HTTP error); 125 on bad arguments. `refresh` fetches again the
// looks added by address, all of them or the one named, and exits with the
// worst of their codes.
import { main, ReelError, text, UsageError } from "./reel.cli.mts";
import { configuredLooks, isUrl } from "./reel.settings.mts";
import { addLook, cachedAddresses, listLooks } from "./reel.look-sources.mts";

const HELP = `Usage: reel-looks list [--brief <brief.json>]
       reel-looks add <url> [--name <name>]
       reel-looks add --from-file <file> --url <url> --name <name>
       reel-looks refresh [<name>]

See the looks available, and fetch one from a web address.

  list      every look with its source, file and address
  add       fetch a look from a public address into the fetched looks,
            or store one the session read from a protected address
  refresh   fetch again the looks added by address

  --brief <file>      the film whose own looks/ to include (default: brief.json)
  --name <name>       the look's name (default: from the address)
  --from-file <file>  the look's text, read by the session from --url
  --url <url>         the address the file was read from`;

await main(
  {
    name: "reel-looks",
    help: HELP,
    options: {
      brief: { type: "string", default: "brief.json" },
      name: { type: "string" },
      "from-file": { type: "string" },
      url: { type: "string" },
    },
  },
  async (values, [action, argument]) => {
    if (action === "list") return listLooks(text(values, "brief")!);

    if (action === "add") {
      const fromFile = text(values, "from-file");
      const url = argument ?? text(values, "url");
      if (!url) throw new UsageError("add: expected an address");
      if (fromFile && !text(values, "name")) {
        throw new UsageError("add --from-file: --name is required");
      }
      const added = await addLook({
        url,
        name: text(values, "name"),
        fromFile,
      });
      console.log(`${added.name}\turl\t${added.file}\t${url}`);
      return;
    }

    if (action === "refresh") {
      const cached = cachedAddresses();
      if (argument && !cached.has(argument)) {
        throw new UsageError(`refresh: no fetched look named ${argument}`);
      }
      // Every fetched look, and every address the settings list that is not
      // fetched yet.
      const known = new Set(cached.values());
      const looks: { url: string; name?: string }[] = argument
        ? [{ name: argument, url: cached.get(argument)! }]
        : [
            ...[...cached].map(([name, url]) => ({ name, url })),
            ...configuredLooks()
              .filter((entry) => isUrl(entry) && !known.has(entry))
              .map((url) => ({ url })),
          ];
      for (const look of looks) {
        try {
          const added = await addLook(look);
          console.log(`${added.name}\turl\t${added.file}\t${look.url}`);
        } catch (error) {
          if (!(error instanceof ReelError)) throw error;
          console.error(`reel-looks: ${error.message}`);
          process.exitCode = Math.max(
            Number(process.exitCode ?? 0),
            error.code,
          );
        }
      }
      return;
    }

    throw new UsageError(
      `expected list, add or refresh, got ${action ?? "nothing"}; see --help`,
    );
  },
);
