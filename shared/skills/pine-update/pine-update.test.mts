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

function writeLocalMacPlist(appPath: string, version: string) {
  const contents = path.join(appPath, "Contents");
  fs.mkdirSync(contents, { recursive: true });
  fs.writeFileSync(
    path.join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
</dict>
</plist>
`,
  );
}

function setupFakeEnv(opts: {
  sshStdout?: string;
  scpExitCode?: number;
  localMacVersion?: string | null;
  remoteMacVersion?: string;
  remoteMacOnline?: boolean;
  withAndroid?: boolean;
  androidVersion?: string;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-update-test-"));
  const fakeBin = path.join(dir, "bin");
  const cacheDir = path.join(dir, "cache");
  const fakeApp = path.join(dir, "Pine.app");
  const stdinCapture = path.join(dir, "ssh-stdin.txt");
  const adbLog = path.join(dir, "adb-install.log");
  fs.mkdirSync(fakeBin, { recursive: true });

  if (opts.localMacVersion !== null) {
    writeLocalMacPlist(fakeApp, opts.localMacVersion ?? "0.93.0");
  }

  const peers: Record<string, unknown> = {
    p1: {
      DNSName: "remote-mac.tail.ts.net.",
      HostName: "remote-mac",
      OS: "macOS",
      TailscaleIPs: ["100.64.0.2"],
      Online: opts.remoteMacOnline ?? true,
    },
  };
  if (opts.withAndroid) {
    peers.p2 = {
      DNSName: "pixel.tail.ts.net.",
      HostName: "Pixel-11",
      OS: "android",
      TailscaleIPs: ["100.64.0.3"],
      Online: true,
    };
  }

  const tailscale = path.join(fakeBin, "tailscale");
  writeExecutable(
    tailscale,
    `#!/usr/bin/env bash
cat <<'JSON'
${JSON.stringify({
  Self: {
    DNSName: "local-mac.tail.ts.net.",
    HostName: "local-mac",
    OS: "macOS",
    TailscaleIPs: ["100.64.0.1"],
    Online: true,
  },
  Peer: peers,
})}
JSON
`,
  );

  const gh = path.join(fakeBin, "gh");
  writeExecutable(
    gh,
    `#!/usr/bin/env bash
if [ "$1" = "release" ] && [ "$2" = "view" ]; then
  echo '{"tagName":"v0.93.0","assets":[{"name":"Pine-0.93.0-arm64.zip"},{"name":"Pine-0.93.0.apk"}]}'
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
  printf 'fake-asset' > "$dir/$pattern"
  exit 0
fi
exit 1
`,
  );

  writeExecutable(
    path.join(fakeBin, "scp"),
    `#!/usr/bin/env bash\nexit ${opts.scpExitCode ?? 0}\n`,
  );

  const remoteMacVersion = opts.remoteMacVersion ?? "0.92.1";
  const sshStdout = opts.sshStdout ?? "0.93.0";
  writeExecutable(
    path.join(fakeBin, "ssh"),
    `#!/usr/bin/env bash
last="\${!#}"
if [ "$last" = "bash -s" ]; then
  cat > ${JSON.stringify(stdinCapture)}
  if [ -n ${JSON.stringify(sshStdout)} ]; then
    printf '%s\\n' ${JSON.stringify(sshStdout)}
  fi
  exit 0
fi
printf 'arm64\\n%s\\n' ${JSON.stringify(remoteMacVersion)}
`,
  );

  const androidVersionFile = path.join(dir, "android-version.txt");
  fs.writeFileSync(androidVersionFile, opts.androidVersion ?? "0.92.1");

  const adb = path.join(fakeBin, "adb");
  writeExecutable(
    adb,
    `#!/usr/bin/env bash
if [ "$1" = "devices" ]; then
  printf 'List of devices attached\\n100.64.0.3:5555 device model:Pixel_11\\n'
  exit 0
fi
if [ "$1" = "-s" ] && [ "$3" = "shell" ]; then
  ver="$(cat ${JSON.stringify(androidVersionFile)})"
  printf 'versionName=%s\\nversionCode=930\\n' "$ver"
  exit 0
fi
if [ "$1" = "-s" ] && [ "$3" = "install" ]; then
  printf '%s\\n' "$*" >> ${JSON.stringify(adbLog)}
  printf '0.93.0' > ${JSON.stringify(androidVersionFile)}
  printf 'Success\\n'
  exit 0
fi
exit 1
`,
  );

  return {
    dir,
    stdinCapture,
    adbLog,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
      XDG_CACHE_HOME: cacheDir,
      PINE_UPDATE_TAILSCALE: tailscale,
      PINE_UPDATE_GH: gh,
      PINE_UPDATE_ADB: adb,
      PINE_UPDATE_MAC_APP: fakeApp,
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

test("pine-update blocks Android update when local Mac host is still older", () => {
  const fixture = setupFakeEnv({
    localMacVersion: "0.92.1",
    remoteMacVersion: "0.92.1",
    withAndroid: true,
  });
  try {
    const res = spawnSync(process.execPath, [binPath, "v0.93.0"], {
      env: fixture.env,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /remote-mac.*0\.93\.0\s+0\.93\.0\s+updated/);
    assert.match(
      res.stdout,
      /pixel.*blocked \(update Mac host\(s\) first: local-mac \(0\.92\.1\)\)/,
    );
    assert.equal(fs.existsSync(fixture.adbLog), false);
  } finally {
    fixture.cleanup();
  }
});

test("pine-update blocks Android update even with --only when a Mac host is older", () => {
  const fixture = setupFakeEnv({
    localMacVersion: "0.92.1",
    remoteMacVersion: "0.93.0",
    withAndroid: true,
  });
  try {
    const res = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--only", "pixel"],
      { env: fixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 1);
    assert.match(
      res.stdout,
      /pixel.*blocked \(update Mac host\(s\) first: local-mac \(0\.92\.1\)\)/,
    );
    assert.equal(fs.existsSync(fixture.adbLog), false);
  } finally {
    fixture.cleanup();
  }
});

test("pine-update blocks Android update when a remote Mac host fails to update", () => {
  const fixture = setupFakeEnv({
    localMacVersion: "0.93.0",
    remoteMacVersion: "0.92.1",
    scpExitCode: 1,
    withAndroid: true,
  });
  try {
    const res = spawnSync(process.execPath, [binPath, "v0.93.0"], {
      env: fixture.env,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /remote-mac.*scp failed/);
    assert.match(
      res.stdout,
      /pixel.*blocked \(update Mac host\(s\) first: remote-mac \(0\.92\.1\)\)/,
    );
    assert.equal(fs.existsSync(fixture.adbLog), false);
  } finally {
    fixture.cleanup();
  }
});

test("pine-update updates Android once all reachable Mac hosts are at or above target", () => {
  const fixture = setupFakeEnv({
    localMacVersion: "0.93.0",
    remoteMacVersion: "0.92.1",
    withAndroid: true,
  });
  try {
    const res = spawnSync(process.execPath, [binPath, "v0.93.0"], {
      env: fixture.env,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /remote-mac.*0\.93\.0\s+0\.93\.0\s+updated/);
    assert.match(res.stdout, /pixel.*0\.93\.0\s+0\.93\.0\s+updated/);
    assert.equal(fs.existsSync(fixture.adbLog), true);
  } finally {
    fixture.cleanup();
  }
});

test("pine-update allows Android update when an offline Mac is unreachable or --allow-older-hosts is set", () => {
  const offlineFixture = setupFakeEnv({
    localMacVersion: "0.93.0",
    remoteMacOnline: false,
    withAndroid: true,
  });
  try {
    const res = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--only", "pixel"],
      { env: offlineFixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /pixel.*0\.93\.0\s+0\.93\.0\s+updated/);
  } finally {
    offlineFixture.cleanup();
  }

  const overrideFixture = setupFakeEnv({
    localMacVersion: "0.92.1",
    remoteMacVersion: "0.92.1",
    withAndroid: true,
  });
  try {
    const res = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--only", "pixel", "--allow-older-hosts"],
      { env: overrideFixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /pixel.*0\.93\.0\s+0\.93\.0\s+updated/);
  } finally {
    overrideFixture.cleanup();
  }
});

test("pine-update --dry-run reflects hosts-first guard with and without --include-self", () => {
  const fixture = setupFakeEnv({
    localMacVersion: "0.92.1",
    remoteMacVersion: "0.93.0",
    withAndroid: true,
  });
  try {
    const withoutSelf = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--dry-run"],
      { env: fixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(
      withoutSelf.status,
      0,
      `${withoutSelf.stdout}\n${withoutSelf.stderr}`,
    );
    assert.match(
      withoutSelf.stdout,
      /pixel.*blocked \(update Mac host\(s\) first: local-mac \(0\.92\.1\)\)/,
    );

    const withSelf = spawnSync(
      process.execPath,
      [binPath, "v0.93.0", "--dry-run", "--include-self"],
      { env: fixture.env, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(withSelf.status, 0, `${withSelf.stdout}\n${withSelf.stderr}`);
    assert.match(
      withSelf.stdout,
      /local-mac.*would update \(0\.92\.1 -> 0\.93\.0\)/,
    );
    assert.match(
      withSelf.stdout,
      /pixel.*would update \(0\.92\.1 -> 0\.93\.0\)/,
    );
  } finally {
    fixture.cleanup();
  }
});
