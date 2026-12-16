import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const binPath = path.join(here, "bin/pine-update");

function writeExecutable(filePath: string, body: string) {
  fs.writeFileSync(filePath, body, { mode: 0o755 });
}

function setupFakeEnv(opts: { sshStdout: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-update-test-"));
  const fakeBin = path.join(dir, "bin");
  const cacheDir = path.join(dir, "cache");
  const stdinCapture = path.join(dir, "ssh-stdin.txt");
  fs.mkdirSync(fakeBin, { recursive: true });

  const tailscale = path.join(fakeBin, "tailscale");
  writeExecutable(
    tailscale,
    `#!/usr/bin/env bash
cat <<'JSON'
{
  "Self": { "DNSName": "local-mac.tail.ts.net.", "HostName": "local-mac", "OS": "macOS", "TailscaleIPs": ["100.64.0.1"], "Online": true },
  "Peer": {
    "p1": { "DNSName": "remote-mac.tail.ts.net.", "HostName": "remote-mac", "OS": "macOS", "TailscaleIPs": ["100.64.0.2"], "Online": true }
  }
}
JSON
`,
  );

  const gh = path.join(fakeBin, "gh");
  writeExecutable(
    gh,
    `#!/usr/bin/env bash
if [ "$1" = "release" ] && [ "$2" = "view" ]; then
  echo '{"tagName":"v0.93.0","assets":[{"name":"Pine-0.93.0-arm64.zip"}]}'
  exit 0
fi
if [ "$1" = "release" ] && [ "$2" = "download" ]; then
  shift 2
  dir="."
  pattern=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -D) dir="$2"; shift 2 ;;
      -p) pattern="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  mkdir -p "$dir"
  printf 'fake-zip' > "$dir/$pattern"
  exit 0
fi
exit 1
`,
  );

  writeExecutable(path.join(fakeBin, "scp"), `#!/usr/bin/env bash\nexit 0\n`);

  writeExecutable(
    path.join(fakeBin, "ssh"),
    `#!/usr/bin/env bash
last="\${!#}"
if [ "$last" = "bash -s" ]; then
  cat > ${JSON.stringify(stdinCapture)}
  if [ -n ${JSON.stringify(opts.sshStdout)} ]; then
    printf '%s\\n' ${JSON.stringify(opts.sshStdout)}
  fi
  exit 0
fi
printf 'arm64\\n0.92.1\\n'
`,
  );

  return {
    dir,
    stdinCapture,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
      XDG_CACHE_HOME: cacheDir,
      PINE_UPDATE_TAILSCALE: tailscale,
      PINE_UPDATE_GH: gh,
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test("pine-update pipes the macOS install script over SSH stdin and succeeds on matching version", () => {
  const fixture = setupFakeEnv({ sshStdout: "0.93.0" });
  try {
    const res = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--only", "remote-mac"],
      { env: fixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /remote-mac.*0\.93\.0\s+0\.93\.0\s+updated/);
    const received = fs.readFileSync(fixture.stdinCapture, "utf8");
    assert.match(received, /ditto -x -k/);
    assert.match(received, /CFBundleShortVersionString/);
  } finally {
    fixture.cleanup();
  }
});

test("pine-update fails when the macOS install produces no version output", () => {
  const fixture = setupFakeEnv({ sshStdout: "" });
  try {
    const res = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--only", "remote-mac"],
      { env: fixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 1);
    assert.match(res.stdout, /install produced no version output/);
  } finally {
    fixture.cleanup();
  }
});

test("pine-update fails when the macOS install reports an unexpected version", () => {
  const fixture = setupFakeEnv({ sshStdout: "0.92.1" });
  try {
    const res = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--only", "remote-mac"],
      { env: fixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 1);
    assert.match(
      res.stdout,
      /version mismatch after install \(got 0\.92\.1, expected 0\.93\.0\)/,
    );
  } finally {
    fixture.cleanup();
  }
});
