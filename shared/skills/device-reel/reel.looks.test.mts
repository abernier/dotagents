import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { command, commandAsync, scratchDirectory } from "./reel.support.mts";

const skill = dirname(fileURLToPath(import.meta.url));
const example = JSON.parse(
  readFileSync(join(skill, "brief.example.json"), "utf8"),
);

// The stand-in for the web: one server on a port of the system's choosing.
// What each path answers is a field of `pages`, which a test may change.
const pages: Record<string, (response: ServerResponse) => void> = {
  "/looks/made-up.md": (response) => {
    response.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
    response.end(`# Look: made-up\n\nLens: 7 mm, on a unicycle.\n`);
  },
  "/moved": (response) => {
    response.writeHead(302, { location: "/looks/made-up.md" });
    response.end();
  },
  "/elsewhere": (response) => {
    response.writeHead(302, { location: "file:///etc/hosts" });
    response.end();
  },
  "/huge.md": (response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("x".repeat(300 * 1024));
  },
  "/picture.md": (response) => {
    response.writeHead(200, { "content-type": "image/png" });
    response.end("not a look");
  },
  "/private.md": (response) => {
    response.writeHead(403, { "content-type": "text/plain" });
    response.end("forbidden");
  },
  "/sign-in.md": (response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<html><form>Sign in</form></html>");
  },
};
const server = createServer((request, response) => {
  const page = pages[request.url ?? ""];
  if (page) return page(response);
  response.writeHead(404);
  response.end();
});
await new Promise<void>((listening) =>
  server.listen(0, "127.0.0.1", listening),
);
const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

/**
 * A scratch film with the look commands ready to run in it, on settings of
 * its own.
 */
function film() {
  const directory = scratchDirectory();
  return {
    directory,
    cache: join(directory, ".reel", "looks", ".cache"),
    looks: commandAsync("reel-looks", directory),
    config: command("reel-config", directory),
    briefCheck: command("reel-brief-check", directory),
    doctor: command("reel-doctor", directory),
    /**
     * Writes the film's brief: the example, with this look.
     *
     * @param look The look's name or address.
     */
    brief: (look: string) =>
      writeFileSync(
        join(directory, "brief.json"),
        JSON.stringify({ ...example, look }),
      ),
  };
}

test("a public look is fetched into the cache, with its address beside it", async () => {
  const { cache, looks } = film();
  const result = await looks(["add", `${web}/looks/made-up.md`]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `made-up\turl\t${join(cache, "made-up.md")}\t${web}/looks/made-up.md\n`,
  );
  assert.match(readFileSync(join(cache, "made-up.md"), "utf8"), /unicycle/);
  const sidecar = JSON.parse(readFileSync(join(cache, "made-up.json"), "utf8"));
  assert.equal(sidecar.url, `${web}/looks/made-up.md`);
  assert.equal(sidecar.via, "fetch");
  assert.ok(Date.parse(sidecar.fetched) > 0);
});

test("a redirect on the web is followed, and the look takes the name given", async () => {
  const { cache, looks } = film();
  const result = await looks(["add", `${web}/moved`, "--name", "renamed"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(cache, "renamed.md"), "utf8"), /unicycle/);
});

test("a redirect off the web is refused: exit 1", async () => {
  const { cache, looks } = film();
  const result = await looks(["add", `${web}/elsewhere`]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refused a redirect to file:/);
  assert.equal(existsSync(cache), false);
});

test("a document over the size cap is refused: exit 1", async () => {
  const { cache, looks } = film();
  const result = await looks(["add", `${web}/huge.md`]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /larger than 256 KiB/);
  assert.equal(existsSync(join(cache, "huge.md")), false);
});

test("a document that is not text is refused: exit 1", async () => {
  const { looks } = film();
  const result = await looks(["add", `${web}/picture.md`]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a text document \(image\/png\)/);
});

test("a protected address exits 3 and says how the session adds the look", async () => {
  const { cache, looks } = film();
  const result = await looks(["add", `${web}/private.md`]);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /protected, HTTP 403/);
  assert.match(
    result.stderr,
    new RegExp(
      `reel-looks add --from-file <file> --url ${web}/private.md --name <name>`,
    ),
  );
  assert.equal(existsSync(join(cache, "private.md")), false);
});

test("a sign-in page in place of the document is protected too: exit 3", async () => {
  const { looks } = film();
  const result = await looks(["add", `${web}/sign-in.md`]);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /answers with a web page/);
});

test("a look the session read itself lands in the same cache, with the same sidecar", async () => {
  const { directory, cache, looks, briefCheck, brief } = film();
  writeFileSync(join(directory, "read.md"), "# Look: guarded\n\nLens: 7 mm.\n");
  const added = await looks([
    ...["add", "--from-file", "read.md"],
    ...["--url", `${web}/private.md`, "--name", "guarded"],
  ]);
  assert.equal(added.status, 0, added.stderr);
  const sidecar = JSON.parse(readFileSync(join(cache, "guarded.json"), "utf8"));
  assert.deepEqual(
    { url: sidecar.url, via: sidecar.via },
    { url: `${web}/private.md`, via: "file" },
  );

  // The brief may name the look by its name or by its address.
  for (const look of ["guarded", `${web}/private.md`]) {
    brief(look);
    const result = briefCheck();
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});

test("a file that is not text is refused as a look", async () => {
  const { directory, looks } = film();
  writeFileSync(join(directory, "read.bin"), Buffer.from([1, 0, 2]));
  const result = await looks([
    ...["add", "--from-file", "read.bin"],
    ...["--url", `${web}/private.md`, "--name", "guarded"],
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a text document/);
});

test("a name already taken by another address is refused: exit 125", async () => {
  const { looks } = film();
  await looks(["add", `${web}/looks/made-up.md`]);
  const result = await looks(["add", `${web}/moved`, "--name", "made-up"]);
  assert.equal(result.status, 125);
  assert.match(result.stderr, /already .*made-up\.md: pass another --name/);
});

test("refresh fetches a look again, and reports a protected one with exit 3", async () => {
  const { directory, cache, looks } = film();
  await looks(["add", `${web}/looks/made-up.md`]);
  writeFileSync(join(cache, "made-up.md"), "stale");
  const refreshed = await looks(["refresh", "made-up"]);
  assert.equal(refreshed.status, 0, refreshed.stderr);
  assert.match(readFileSync(join(cache, "made-up.md"), "utf8"), /unicycle/);

  writeFileSync(join(directory, "read.md"), "# Look: guarded\n");
  await looks([
    ...["add", "--from-file", "read.md"],
    ...["--url", `${web}/private.md`, "--name", "guarded"],
  ]);
  writeFileSync(join(cache, "made-up.md"), "stale");
  const all = await looks(["refresh"]);
  assert.equal(all.status, 3);
  assert.match(all.stderr, /private\.md: protected, HTTP 403/);
  // The public look is refreshed all the same; the protected one keeps its text.
  assert.match(readFileSync(join(cache, "made-up.md"), "utf8"), /unicycle/);
  assert.match(readFileSync(join(cache, "guarded.md"), "utf8"), /guarded/);
});

test("a brief naming an address that is not fetched says how to add it", () => {
  const { briefCheck, brief } = film();
  brief(`${web}/looks/made-up.md`);
  const result = briefCheck();
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(
      `^ {2}look: ${web}/looks/made-up.md is not fetched yet, run: reel-looks add ${web}/looks/made-up.md$`,
      "m",
    ),
  );
});

test("the fetched looks are the source `url` in every listing", async () => {
  const { cache, looks, briefCheck } = film();
  await looks(["add", `${web}/looks/made-up.md`]);
  const line = `made-up\turl\t${join(cache, "made-up.md")}\t${web}/looks/made-up.md\n`;
  assert.equal((await looks(["list"])).stdout, line);
  assert.equal(briefCheck(["--looks"]).stdout, line);
});

test("the settings list folders, searched in order after the private looks", () => {
  const { directory, config, briefCheck, brief } = film();
  for (const source of ["second", "first"]) {
    mkdirSync(join(directory, source));
    writeFileSync(join(directory, source, "duo.md"), "# Look: duo\n");
  }
  assert.equal(config(["add", "looks", "second"]).status, 0);
  assert.equal(config(["add", "looks", "first"]).status, 0);
  brief("duo");
  const result = briefCheck();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout,
    /^note: look duo is taken from config\/second \(.*\), which shadows config\/first \(.*\)$/m,
  );

  // A look of the private folder itself comes first.
  mkdirSync(join(directory, ".reel", "looks"), { recursive: true });
  writeFileSync(join(directory, ".reel", "looks", "duo.md"), "# Look: duo\n");
  assert.match(
    briefCheck().stdout,
    /^note: look duo is taken from private \(.*\), which shadows config\/second \(.*\), config\/first \(.*\)$/m,
  );
});

test("reel-config validates what it writes, and shows what is in effect", () => {
  const { directory, config } = film();
  const missing = config(["add", "looks", "nowhere"]);
  assert.equal(missing.status, 125);
  assert.match(missing.stderr, /no folder at .*nowhere/);
  assert.equal(config(["set", "looks", "x"]).status, 125);
  assert.equal(existsSync(join(directory, ".reel", "reel.json")), false);

  mkdirSync(join(directory, "archive"));
  assert.equal(config(["set", "scripts", "archive"]).status, 0);
  assert.equal(config(["add", "looks", `${web}/looks/made-up.md`]).status, 0);
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, ".reel", "reel.json"), "utf8")),
    {
      looks: [`${web}/looks/made-up.md`],
      scripts: join(directory, "archive"),
    },
  );

  const shown = JSON.parse(config(["show"]).stdout);
  assert.equal(shown.effective.scripts, join(directory, "archive"));
  const overridden = config(["show"], {
    REEL_SCRIPTS: join(directory, "other"),
  });
  assert.equal(
    JSON.parse(overridden.stdout).effective.scripts,
    join(directory, "other"),
  );

  assert.equal(config(["unset", "scripts"]).status, 0);
  assert.equal(
    config(["remove", "looks", `${web}/looks/made-up.md`]).status,
    0,
  );
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, ".reel", "reel.json"), "utf8")),
    { looks: [] },
  );
});

test("an address in the settings is unusable until fetched, then refresh fetches it", async () => {
  const { config, looks, doctor } = film();
  config(["add", "looks", `${web}/looks/made-up.md`]);
  const before = doctor(["--json"]);
  assert.equal(before.status, 1);
  const source = JSON.parse(before.stdout).items.find(
    (item: { item: string }) => item.item === "source url",
  );
  assert.equal(source.status, "missing");
  assert.match(source.detail, /not fetched yet, run: reel-looks add/);

  assert.equal((await looks(["refresh"])).status, 0);
  const after = JSON.parse(doctor(["--json"]).stdout).items;
  assert.deepEqual(
    after
      .filter((item: { item: string }) => item.item === "look")
      .map((item: { status: string; detail: string }) => [
        item.status,
        item.detail,
      ]),
    [["ok", "made-up"]],
  );
});

test("reel-doctor reports each item, and fails while something is missing", () => {
  const { directory, doctor } = film();
  const blender = join(directory, "stand-in-blender");
  writeFileSync(blender, "#!/bin/sh\necho 'Blender 9.9.9 stand-in'\n", {
    mode: 0o755,
  });

  const bare = doctor([], { BLENDER: blender });
  assert.equal(bare.status, 1);
  assert.match(bare.stdout, /^ok\tnode\t/m);
  assert.match(
    bare.stdout,
    new RegExp(
      `^ok\\tblender\\t${blender} \\(Blender 9\\.9\\.9 stand-in\\)$`,
      "m",
    ),
  );
  assert.match(bare.stdout, /^(ok|missing)\tffmpeg\t/m);
  assert.match(bare.stdout, /^missing\tlook\tno look in any source/m);
  assert.match(bare.stdout, /^ok\tsource skill\t.*: 0 looks$/m);
  assert.match(bare.stdout, /^absent\tscripts\t/m);

  // A look of the film's own is enough.
  mkdirSync(join(directory, "looks"));
  writeFileSync(join(directory, "looks", "made-up.md"), "# Look: made-up\n");
  const ready = doctor(["--json"], { BLENDER: blender });
  const report = JSON.parse(ready.stdout);
  const missing = report.items.filter(
    (item: { status: string; item: string }) =>
      item.status === "missing" && item.item !== "ffmpeg",
  );
  assert.deepEqual(missing, []);

  const broken = doctor([], {
    BLENDER: join(directory, "no-blender"),
    REEL_SCRIPTS: join(directory, "no-archive"),
  });
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /^missing\tblender\t/m);
  assert.match(
    broken.stdout,
    /^missing\tscripts\t.*no such folder \(from REEL_SCRIPTS\)$/m,
  );
});

test("the skill's folder runs wherever it is copied, with Node alone", () => {
  const directory = scratchDirectory();
  const copy = join(directory, "device-reel");
  cpSync(skill, copy, { recursive: true });
  writeFileSync(join(directory, "brief.json"), JSON.stringify(example));
  const result = command("reel-brief-check", directory)(["--help"]);
  assert.equal(result.status, 0, result.stderr);

  // Each command starts from the copy, far from any installed dependency.
  for (const name of [
    "brief-check",
    "contact-sheet",
    "render-shot",
    "assemble",
    "doctor",
    "looks",
    "config",
  ]) {
    const help = command(`device-reel/bin/reel-${name}`, directory)(["--help"]);
    assert.equal(help.status, 0, `${name}: ${help.stderr}`);
    assert.match(help.stdout, new RegExp(`^Usage: reel-${name}`));
  }
});
