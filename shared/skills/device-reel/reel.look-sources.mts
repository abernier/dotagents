// Where a film's look comes from. A look is a Markdown file named after it,
// prose for the agent to read, and a look source is a folder of them. The
// sources are searched in this order, first match wins:
//
// 1. film: the film's own looks/, beside its brief;
// 2. private: the private folder, looks/ beside the settings file
//    (~/.agents/looks) or the folders REEL_LOOKS names, separated by ":".
//    Its own files first, then each of its immediate subfolders in name
//    order, links to folders followed (private/<subfolder>);
// 3. config/<folder>: the folders the settings file lists, in that order;
// 4. url: the looks fetched from a web address, kept in looks/.cache beside
//    the settings file, each with a sidecar <name>.json recording its address;
// 5. skill: the looks this skill ships.
//
// What a look must define: looks/TEMPLATE.md, beside this file.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isObject, ReelError, UsageError } from "./reel.cli.mts";
import {
  cacheFolder,
  configuredLooks,
  isUrl,
  privateFolders,
} from "./reel.settings.mts";

/** A look's name: lower case, digits and hyphens. TEMPLATE is therefore none. */
const LOOK_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The largest look accepted, in bytes: a look is a page or two of prose. */
const SIZE_CAP = 256 * 1024;

/** How many redirects a fetch follows. */
const REDIRECT_CAP = 5;

/** The exit code for a look behind a sign-in: the session must fetch it. */
export const PROTECTED = 3;

/** One place looks are searched in. */
export type Source = {
  /** How messages name it: film, private, private/<subfolder>, config/<folder>, url, skill. */
  name: string;
  /** Its folder, or the address of a look that is not fetched yet. */
  folder: string;
  /** The names of the looks it holds, sorted. */
  looks: string[];
  /** Why it cannot be used, when it cannot: an offline folder, a dangling link. */
  unreadable?: string;
};

/**
 * Reads one folder as a look source.
 *
 * @param name How messages name the source.
 * @param folder The folder.
 * @param optional Whether the folder may be absent without being a fault.
 */
function readSource(name: string, folder: string, optional: boolean) {
  const source: Source = { name, folder, looks: [] };
  const subfolders: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(folder);
  } catch (error) {
    const absent = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (!(optional && absent)) source.unreadable = "unreadable";
    return { source, subfolders };
  }
  for (const entry of entries.sort()) {
    if (entry.startsWith(".")) continue;
    // stat follows a link: a link to a folder is a folder, a link to
    // nothing is undefined.
    const stat = statSync(join(folder, entry), { throwIfNoEntry: false });
    if (stat === undefined || stat.isDirectory()) {
      if (!entry.endsWith(".md")) subfolders.push(entry);
    } else if (entry.endsWith(".md")) {
      const look = entry.slice(0, -".md".length);
      if (LOOK_NAME.test(look)) source.looks.push(look);
    }
  }
  return { source, subfolders };
}

/**
 * The address each fetched look came from, by look name.
 */
export function cachedAddresses() {
  const folder = cacheFolder();
  const addresses = new Map<string, string>();
  for (const look of readSource("url", folder, true).source.looks) {
    try {
      const sidecar: unknown = JSON.parse(
        readFileSync(join(folder, `${look}.json`), "utf8"),
      );
      if (isObject(sidecar) && typeof sidecar.url === "string") {
        addresses.set(look, sidecar.url);
      }
    } catch {
      // A look without its sidecar is still a look; it only has no address.
    }
  }
  return addresses;
}

/**
 * Every look source of a film, in search order.
 *
 * @param briefPath The film's brief.json; it need not exist.
 */
export function lookSources(briefPath: string) {
  const film = join(dirname(resolve(briefPath)), "looks");
  const skill = join(dirname(fileURLToPath(import.meta.url)), "looks");
  const sources = [readSource("film", film, true).source];

  const { folders, named } = privateFolders();
  for (const folder of folders) {
    // The default private folder may not exist yet; one the user named must.
    const { source, subfolders } = readSource("private", folder, !named);
    sources.push(source);
    for (const subfolder of subfolders) {
      sources.push(
        readSource(`private/${subfolder}`, join(folder, subfolder), false)
          .source,
      );
    }
  }

  const fetched = new Set(cachedAddresses().values());
  for (const entry of configuredLooks()) {
    if (!isUrl(entry)) {
      sources.push(
        readSource(`config/${basename(entry)}`, entry, false).source,
      );
    } else if (!fetched.has(entry)) {
      sources.push({
        name: "url",
        folder: entry,
        looks: [],
        unreadable: `not fetched yet, run: reel-looks add ${entry}`,
      });
    }
  }
  sources.push(readSource("url", cacheFolder(), true).source);
  sources.push(readSource("skill", skill, false).source);
  return sources;
}

/**
 * Describes a source in one line: its name, its folder, what it holds.
 *
 * @param source The source.
 */
export function sourceLine(source: Source) {
  const holds = source.unreadable ?? (source.looks.join(", ") || "no look");
  return `${source.name} (${source.folder}): ${holds}`;
}

/**
 * Searches a film's look sources for a look, given by name or by the web
 * address it was fetched from.
 *
 * @param briefPath The film's brief.json.
 * @param look The look's name or address.
 */
export function findLook(briefPath: string, look: string) {
  const sources = lookSources(briefPath);
  let name: string | undefined = look;
  let candidates = sources;
  if (isUrl(look)) {
    // An address names one fetched look, and only the fetched copy.
    name = [...cachedAddresses()].find(([, url]) => url === look)?.[0];
    candidates = sources.filter(
      (source) => source.name === "url" && !source.unreadable,
    );
  }
  const [found, ...shadowed] = candidates.filter(
    (source) => name !== undefined && source.looks.includes(name),
  );
  return {
    sources,
    /** The look's name, when it has one. */
    name,
    /** The source the look is taken from, when there is one. */
    found,
    /** The later sources holding a look of the same name. */
    shadowed,
    unreadable: sources.filter((source) => source.unreadable),
  };
}

/**
 * Prints every look of every source, one per line: its name, its source, its
 * file, its address when it was fetched. A look shadowed by an earlier
 * source says so; a source that cannot be used gets a line of its own.
 *
 * @param briefPath The film's brief.json; it need not exist.
 */
export function listLooks(briefPath: string) {
  const addresses = cachedAddresses();
  const seen = new Set<string>();
  for (const source of lookSources(briefPath)) {
    if (source.unreadable) {
      console.log(`${source.name}: ${source.unreadable} (${source.folder})`);
    }
    for (const look of source.looks) {
      const columns = [look, source.name, join(source.folder, `${look}.md`)];
      if (source.name === "url" && addresses.has(look)) {
        columns.push(addresses.get(look)!);
      }
      if (seen.has(look)) columns.push("shadowed");
      console.log(columns.join("\t"));
      seen.add(look);
    }
  }
}

/**
 * Checks that bytes are a look: text, of a page or two.
 *
 * @param bytes The content.
 * @param from Where it comes from, for the message.
 */
function lookText(bytes: Uint8Array, from: string) {
  if (bytes.length > SIZE_CAP) {
    throw new ReelError(
      `${from}: larger than ${SIZE_CAP / 1024} KiB, a look is a page or two of text`,
    );
  }
  if (bytes.length === 0 || bytes.includes(0)) {
    throw new ReelError(`${from}: not a text document`);
  }
  return new TextDecoder().decode(bytes);
}

/** What to tell the agent when an address will not give its document up. */
function protectedMessage(url: string, why: string) {
  return [
    `${url}: ${why}.`,
    "Read the document with a connector or an authenticated tool of this session, save it to a file, then run:",
    `  reel-looks add --from-file <file> --url ${url} --name <name>`,
    "With no access to it, say so to the user: a look is never guessed.",
  ].join("\n");
}

/**
 * Fetches a look from a public web address, following redirects by hand so
 * that each hop stays on the web and never leaves https for http.
 *
 * @param address The address.
 */
async function fetchLook(address: string) {
  let url = new URL(address);
  for (let hop = 0; ; hop++) {
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
        headers: { accept: "text/markdown, text/plain;q=0.9, text/*;q=0.5" },
      });
    } catch (error) {
      throw new ReelError(`${url}: cannot fetch: ${(error as Error).message}`);
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      const next = new URL(location, url);
      const web = next.protocol === "https:" || next.protocol === "http:";
      if (!web || (url.protocol === "https:" && next.protocol === "http:")) {
        throw new ReelError(`${url}: refused a redirect to ${next.protocol}`);
      }
      if (hop >= REDIRECT_CAP) {
        throw new ReelError(`${address}: more than ${REDIRECT_CAP} redirects`);
      }
      url = next;
      continue;
    }
    if (response.status === 401 || response.status === 403) {
      throw new ReelError(
        protectedMessage(address, `protected, HTTP ${response.status}`),
        PROTECTED,
      );
    }
    if (!response.ok) {
      throw new ReelError(`${address}: HTTP ${response.status}`);
    }
    const type = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (type === "text/html") {
      throw new ReelError(
        protectedMessage(
          address,
          "answers with a web page, not a document: a sign-in page, or a viewer around the document",
        ),
        PROTECTED,
      );
    }
    if (!type.startsWith("text/")) {
      throw new ReelError(
        `${address}: not a text document (${type || "no content type"})`,
      );
    }
    // Read no further than the cap, whatever the server announces.
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > SIZE_CAP) break;
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(Math.min(size, SIZE_CAP + 1));
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return lookText(bytes, address);
  }
}

/**
 * A look name made from an address: its last path segment, without its
 * extension, in a look name's alphabet.
 *
 * @param address The address.
 */
function nameFrom(address: string) {
  const segment = new URL(address).pathname.split("/").filter(Boolean).at(-1);
  return (segment ?? "")
    .replace(/\.[a-z0-9]+$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Adds a look to the fetched looks, from its address or from a file the
 * session read for it, and records the address beside it.
 *
 * @param look The look's address, a name for it, and a file holding its text
 * when the address is protected.
 */
export async function addLook(look: {
  url: string;
  name?: string;
  fromFile?: string;
}) {
  if (!isUrl(look.url)) {
    throw new UsageError(`expected an http(s) address, got ${look.url}`);
  }
  const name = look.name ?? nameFrom(look.url);
  if (!LOOK_NAME.test(name)) {
    throw new UsageError(
      `--name: a look name is lower case letters, digits and hyphens, got "${name}"`,
    );
  }
  const taken = cachedAddresses().get(name);
  if (taken !== undefined && taken !== look.url) {
    throw new UsageError(
      `the look ${name} is already ${taken}: pass another --name`,
    );
  }

  let content: string;
  if (look.fromFile) {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(look.fromFile);
    } catch (error) {
      throw new UsageError(
        `cannot read ${look.fromFile}: ${(error as Error).message}`,
      );
    }
    content = lookText(bytes, look.fromFile);
  } else {
    content = await fetchLook(look.url);
  }

  const folder = cacheFolder();
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${name}.md`);
  const sidecar = {
    url: look.url,
    fetched: new Date().toISOString(),
    via: look.fromFile ? "file" : "fetch",
  };
  // The look takes its place whole, then its sidecar.
  writeFileSync(`${file}.partial`, content);
  renameSync(`${file}.partial`, file);
  writeFileSync(
    join(folder, `${name}.json`),
    `${JSON.stringify(sidecar, null, 2)}\n`,
  );
  return { name, file };
}
