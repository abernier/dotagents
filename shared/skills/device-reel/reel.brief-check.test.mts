import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { command, scratchDirectory } from "./reel.support.mts";

const skill = dirname(fileURLToPath(import.meta.url));
const example = JSON.parse(
  readFileSync(join(skill, "brief.example.json"), "utf8"),
);

// A look no film should ever use: its one value is plainly invented.
const MADE_UP_LOOK = "# Look: made-up\n\nLens: 7 mm, on a unicycle.\n";

/**
 * Writes look files into a folder, making it.
 *
 * @param folder The folder.
 * @param names The looks' names.
 */
function looks(folder: string, ...names: string[]) {
  mkdirSync(folder, { recursive: true });
  for (const name of names) {
    writeFileSync(join(folder, `${name}.md`), MADE_UP_LOOK);
  }
  return folder;
}

/**
 * A scratch film whose brief is the example with a look of the test's, and a
 * private looks folder of its own holding the look `made-up`.
 *
 * @param changes Fields to replace in the example brief.
 */
function film(changes: Record<string, unknown> = {}) {
  const directory = scratchDirectory();
  const privateLooks = looks(join(directory, "private"), "made-up");
  writeFileSync(
    join(directory, "brief.json"),
    JSON.stringify({ ...example, look: "made-up", ...changes }),
  );
  const briefCheck = command("reel-brief-check", directory);
  return {
    directory,
    privateLooks,
    /**
     * Runs reel-brief-check on the film, with its own private looks.
     *
     * @param args Its arguments.
     * @param env Environment changes, REEL_LOOKS for one.
     */
    check: (args: string[] = [], env: NodeJS.ProcessEnv = {}) =>
      briefCheck(args, { REEL_LOOKS: privateLooks, ...env }),
  };
}

test("the example brief, given a look that exists, is complete: exit 0", () => {
  const { check } = film();
  const result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout, "brief.json: complete\n");
});

test("the example brief's own look is a placeholder the check reports", () => {
  const { check } = film({ look: example.look });
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ {2}look: no look named name-of-a-look/m);
});

test("every missing field is named in one run: exit 1", () => {
  const { check } = film({
    fidelity: undefined,
    duration_seconds: undefined,
    delivery: { ...example.delivery, fps: 0 },
  });
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ {2}fidelity: /m);
  assert.match(result.stdout, /^ {2}duration_seconds: /m);
  assert.match(result.stdout, /^ {2}delivery\.fps: /m);
});

test("an engine outside the allowed values is refused", () => {
  const { check } = film({ engine: { draft: "workbench", final: "cycles" } });
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ {2}engine\.draft: /m);
});

test("a beat on a device the brief does not list is refused", () => {
  const { check } = film({
    story: [{ beat: "open", action: "opens the app", device: "tablet" }],
  });
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ {2}story\.0\.device: no device named tablet/m);
});

test("a brief that cannot be read is a failure of the command: exit 125", () => {
  const { check } = film();
  const result = check(["absent.json"]);
  assert.equal(result.status, 125);
  assert.match(result.stderr, /cannot read/);
});

test("a missing look names every place searched and what each offers", () => {
  const { directory, privateLooks, check } = film({ look: "neon" });
  looks(join(directory, "looks"), "film-only");
  looks(join(privateLooks, "shared"), "from-a-friend");
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  const lines = result.stdout.split("\n");
  const at = lines.indexOf("  look: no look named neon; searched, in order:");
  assert.notEqual(at, -1, result.stdout);
  assert.deepEqual(lines.slice(at + 1, at + 6), [
    `    film (${join(directory, "looks")}): film-only`,
    `    private (${privateLooks}): made-up`,
    `    private/shared (${join(privateLooks, "shared")}): from-a-friend`,
    `    url (${join(directory, ".reel", "looks", ".cache")}): no look`,
    `    skill (${join(skill, "looks")}): no look`,
  ]);
});

test("the template the skill ships is not a look", () => {
  const { check } = film({ look: "TEMPLATE" });
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /look: no look named TEMPLATE/);
});

test("the film's own look wins over a private one, and a note says so", () => {
  const { directory, privateLooks, check } = film();
  looks(join(directory, "looks"), "made-up");
  const result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(
    result.stdout.includes(
      `note: look made-up is taken from film (${join(directory, "looks", "made-up.md")}), which shadows private (${join(privateLooks, "made-up.md")})\n`,
    ),
    result.stdout,
  );
});

test("the private folder's own looks win over its sources, taken in name order", () => {
  const { privateLooks, check } = film({ look: "duo" });
  looks(join(privateLooks, "b-source"), "duo");
  looks(join(privateLooks, "a-source"), "duo");
  const sources = check();
  assert.equal(sources.status, 0, sources.stdout + sources.stderr);
  assert.match(
    sources.stdout,
    /^note: look duo is taken from private\/a-source \(.*\), which shadows private\/b-source \(.*\)$/m,
  );

  looks(privateLooks, "duo");
  const own = check();
  assert.match(
    own.stdout,
    /^note: look duo is taken from private \(.*\), which shadows private\/a-source \(.*\), private\/b-source \(.*\)$/m,
  );
});

test("a folder linked under the private folder is a source", () => {
  const { directory, privateLooks, check } = film({ look: "synced" });
  const elsewhere = looks(join(directory, "cloud", "Looks"), "synced");
  symlinkSync(elsewhere, join(privateLooks, "shared"));
  const result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout, "brief.json: complete\n");
});

test("an unreadable source is named, in a note when the look is found", () => {
  const { directory, privateLooks, check } = film();
  symlinkSync(join(directory, "offline"), join(privateLooks, "shared"));
  const result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout,
    /^note: look source private\/shared \(.*\) is unreadable$/m,
  );
});

test("an unreadable source is named among the places searched", () => {
  const { directory, privateLooks, check } = film({ look: "neon" });
  symlinkSync(join(directory, "offline"), join(privateLooks, "shared"));
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ {4}private\/shared \(.*\): unreadable$/m);
});

test("REEL_LOOKS takes several folders, searched in the order given", () => {
  const { directory, privateLooks, check } = film({ look: "duo" });
  const second = looks(join(directory, "second"), "duo", "only-second");
  looks(privateLooks, "duo");
  const result = check([], { REEL_LOOKS: `${second}:${privateLooks}` });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(
    result.stdout.includes(
      `note: look duo is taken from private (${join(second, "duo.md")}), which shadows private (${join(privateLooks, "duo.md")})\n`,
    ),
    result.stdout,
  );
});

test("a folder named in REEL_LOOKS that does not exist is unreadable", () => {
  const { directory, check } = film({ look: "neon" });
  const result = check([], { REEL_LOOKS: join(directory, "nowhere") });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ {4}private \(.*nowhere\): unreadable$/m);
});

test("--looks lists every look with its source and file", () => {
  const { directory, privateLooks, check } = film();
  looks(join(directory, "looks"), "made-up");
  looks(join(privateLooks, "shared"), "from-a-friend");
  symlinkSync(join(directory, "offline"), join(privateLooks, "team"));
  const result = check(["--looks"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    `made-up\tfilm\t${join(directory, "looks", "made-up.md")}`,
    `made-up\tprivate\t${join(privateLooks, "made-up.md")}\tshadowed`,
    `from-a-friend\tprivate/shared\t${join(privateLooks, "shared", "from-a-friend.md")}`,
    `private/team: unreadable (${join(privateLooks, "team")})`,
  ]);
});

test("camera is optional and accepts none, empty string, or any cameras.json slug", () => {
  for (const camera of [
    undefined,
    "",
    "none",
    "alexa35-master-macro",
    "hasselblad-xcd-120-macro",
    "leica-apo-75",
    "cooke-s4-vision3",
  ]) {
    const { check } = film({ camera });
    const result = check();
    assert.equal(
      result.status,
      0,
      `${String(camera)}: ${result.stdout}${result.stderr}`,
    );
  }
});

test("an unknown or non-string camera profile is refused", () => {
  const unknown = film({ camera: "super-8-fake" }).check();
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stdout, /^ {2}camera: unknown profile super-8-fake/m);

  const nonString = film({ camera: 120 }).check();
  assert.equal(nonString.status, 1, nonString.stderr);
  assert.match(nonString.stdout, /^ {2}camera: expected text/m);
});

test("lighting is optional and accepts none, empty string, any lighting.json slug, or a config object", () => {
  for (const lighting of [
    undefined,
    "",
    "none",
    "layered-gradient-scrim",
    "darkfield-rim-hero",
    "swiss-industrial-tabletop",
    "architectural-chiaroscuro",
    "north-window-editorial",
    { profile: "none" },
    { profile: "layered-gradient-scrim", side: "left" },
    {
      profile: "architectural-chiaroscuro",
      side: "right",
      exposure_bias: -0.25,
      rim: false,
    },
    { profile: "darkfield-rim-hero", exposure_bias: 0.3, rim: 1.4 },
  ]) {
    const { check } = film({ lighting });
    const result = check();
    assert.equal(
      result.status,
      0,
      `${JSON.stringify(lighting)}: ${result.stdout}${result.stderr}`,
    );
  }
});

test("malformed or unknown lighting values are refused", () => {
  const unknown = film({ lighting: "disco-ball" }).check();
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stdout, /^ {2}lighting: unknown profile disco-ball/m);

  const nonStringOrObj = film({ lighting: 42 }).check();
  assert.equal(nonStringOrObj.status, 1, nonStringOrObj.stderr);
  assert.match(nonStringOrObj.stdout, /^ {2}lighting: expected text/m);

  const badObj = film({
    lighting: {
      profile: "unknown-rig",
      side: "top",
      exposure_bias: 10,
      rim: "bright",
      extra: 1,
    },
  }).check();
  assert.equal(badObj.status, 1, badObj.stderr);
  assert.match(badObj.stdout, /^ {2}lighting\.profile: unknown profile/m);
  assert.match(badObj.stdout, /^ {2}lighting\.side: expected left or right/m);
  assert.match(
    badObj.stdout,
    /^ {2}lighting\.exposure_bias: expected a finite number/m,
  );
  assert.match(
    badObj.stdout,
    /^ {2}lighting\.rim: expected a boolean or a number/m,
  );
  assert.match(badObj.stdout, /^ {2}lighting\.extra: unknown field/m);
});
