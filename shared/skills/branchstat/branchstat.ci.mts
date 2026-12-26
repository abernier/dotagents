// CI runner for the reusable `.github/workflows/branchstat.yml` workflow:
// - Runs from the caller's trusted default branch (never checks out PR head code).
// - Resolves the live PR base via the GitHub API (avoiding stale `github.base_ref`
//   on retargeted stacked PRs).
// - Measures each PR against its immediate base branch, and for stacked PRs appends
//   a collapsible cumulative diff against the stack root branch.
// - Refreshes open stacked child/descendant PRs when a parent PR changes, skipping
//   already-current comments and aborting if a child moved to a newer commit.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MARKER = "<!-- branchstat -->";
const META_PREFIX = "<!-- branchstat-meta ";
const TITLE = "## Branch size — net diff by bucket";
const MAX_CHILD_REFRESHES = 10;

export interface OpenPr {
  number: number;
  baseRef: string;
  baseSha: string;
  headRef: string;
  headSha: string;
  sameRepo: boolean;
}

export interface StackContext {
  ancestors: OpenPr[];
  rootBase: string;
  isStacked: boolean;
}

export interface CommentMeta {
  baseSha: string;
  headSha: string;
  rootBase: string;
  rootSha: string;
  chain: string;
}

export function resolveStack(
  prNumber: number,
  baseRef: string,
  openPrs: readonly OpenPr[],
  defaultBranch: string,
): StackContext {
  const byHead = new Map<string, OpenPr>();
  for (const pr of openPrs) {
    if (!pr.sameRepo) continue;
    const prev = byHead.get(pr.headRef);
    if (!prev) {
      byHead.set(pr.headRef, pr);
      continue;
    }
    const prevDefault = prev.baseRef === defaultBranch;
    const curDefault = pr.baseRef === defaultBranch;
    if (
      (!prevDefault && curDefault) ||
      (prevDefault === curDefault && pr.number < prev.number)
    ) {
      byHead.set(pr.headRef, pr);
    }
  }

  const ancestors: OpenPr[] = [];
  const visitedPrs = new Set<number>([prNumber]);
  const visitedRefs = new Set<string>();
  let curBase = baseRef;

  while (curBase !== defaultBranch && !visitedRefs.has(curBase)) {
    visitedRefs.add(curBase);
    const parent = byHead.get(curBase);
    if (!parent || visitedPrs.has(parent.number)) break;
    visitedPrs.add(parent.number);
    ancestors.unshift(parent);
    curBase = parent.baseRef;
  }

  return {
    ancestors,
    rootBase: curBase,
    isStacked: ancestors.length > 0 && curBase !== baseRef,
  };
}

export function findChildPrs(
  prNumber: number,
  headRef: string,
  sameRepo: boolean,
  openPrs: readonly OpenPr[],
  transitive: boolean,
): OpenPr[] {
  if (!sameRepo) return [];
  const result: OpenPr[] = [];
  const seen = new Set<number>([prNumber]);
  const queue: string[] = [headRef];
  const queuedRefs = new Set<string>([headRef]);

  while (queue.length > 0 && result.length < MAX_CHILD_REFRESHES) {
    const targetBase = queue.shift()!;
    const children = openPrs
      .filter((pr) => !seen.has(pr.number) && pr.baseRef === targetBase)
      .sort((a, b) => a.number - b.number);
    for (const child of children) {
      if (result.length >= MAX_CHILD_REFRESHES) break;
      seen.add(child.number);
      result.push(child);
      if (transitive && child.sameRepo && !queuedRefs.has(child.headRef)) {
        queuedRefs.add(child.headRef);
        queue.push(child.headRef);
      }
    }
  }

  return result;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatMeta(meta: CommentMeta): string {
  const safeRoot = meta.rootBase.replaceAll("-->", "").replace(/\s+/g, "_");
  return `${META_PREFIX}base=${meta.baseSha} head=${meta.headSha} root=${safeRoot}@${meta.rootSha} chain=${meta.chain} -->`;
}

function splitBranchstatMd(raw: string): {
  heading: string;
  headline: string | null;
  body: string;
  disclaimer: string | null;
  footer: string | null;
} {
  const trimmed = raw.trim();
  const footerIdx = trimmed.indexOf("\n---\n");
  const mainPart =
    footerIdx >= 0 ? trimmed.slice(0, footerIdx).trim() : trimmed;
  const footer = footerIdx >= 0 ? trimmed.slice(footerIdx + 1).trim() : null;

  const lines = mainPart.split("\n");
  let heading = TITLE;
  let start = 0;
  if (lines[0]?.startsWith("## ")) {
    heading = lines[0];
    start = 1;
    while (start < lines.length && lines[start] === "") start++;
  }

  let end = lines.length;
  let disclaimer: string | null = null;
  if (
    end > start &&
    lines[end - 1].startsWith("<sub>The total above is the whole diff")
  ) {
    disclaimer = lines[end - 1];
    end--;
    while (end > start && lines[end - 1] === "") end--;
  }

  const bodyLines = lines.slice(start, end);
  const headline = bodyLines[0]?.startsWith("**") ? bodyLines[0] : null;

  return {
    heading,
    headline,
    body: bodyLines.join("\n"),
    disclaimer,
    footer,
  };
}

export function assembleComment(
  sliceMd: string,
  cumulativeMd: string | null,
  prNumber: number,
  stack: StackContext,
  metaLine: string,
  marker: string = DEFAULT_MARKER,
): string {
  const header = `${marker}\n${metaLine}\n`;
  if (!stack.isStacked || !cumulativeMd) {
    return `${header}${sliceMd.trimEnd()}\n`;
  }

  const slice = splitBranchstatMd(sliceMd);
  const cum = splitBranchstatMd(cumulativeMd);

  const breadcrumb = `Stacked on \`${stack.rootBase}\` → ${stack.ancestors.map((p) => `#${p.number}`).join(" → ")} → **#${prNumber}**`;

  const plainHeadline = cum.headline ? cum.headline.replaceAll("**", "") : null;
  const summaryTitle = plainHeadline
    ? `Cumulative stack vs <code>origin/${escapeHtml(stack.rootBase)}</code> — ${escapeHtml(plainHeadline)}`
    : `Cumulative stack vs <code>origin/${escapeHtml(stack.rootBase)}</code>`;

  const cumBodyLines = cum.body.split("\n");
  const cumContent = cum.headline
    ? cumBodyLines.slice(1).join("\n").trimStart()
    : cum.body;

  const cumulativeBlock = [
    `<details><summary>${summaryTitle}</summary>`,
    "",
    cumContent,
    "",
    `<sub>Reproduce locally with \`/branchstat origin/${stack.rootBase}\`.</sub>`,
    "",
    "</details>",
  ].join("\n");

  const sections = [slice.heading, breadcrumb, slice.body, cumulativeBlock];
  if (slice.disclaimer) sections.push(slice.disclaimer);
  if (slice.footer) sections.push(slice.footer);

  return `${header}${sections.join("\n\n")}\n`;
}

export function assertSafeRef(ref: string): void {
  if (
    !ref ||
    ref.startsWith("-") ||
    ref.includes("..") ||
    ref.includes("@{") ||
    /[\s\x00-\x1f\x7f~^:?*[\\]/.test(ref)
  ) {
    throw new Error(`Unsafe git ref: ${JSON.stringify(ref)}`);
  }
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    env: env ?? process.env,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// Pass GitHub auth in git's env config (never persisted to `.git/config` and never
// exposed in process argv) so `git fetch` works on both public and private repos
// even with `actions/checkout`'s `persist-credentials: false`.
function gitAuthEnv(): NodeJS.ProcessEnv {
  const token = process.env.GH_TOKEN;
  if (!token) return process.env;
  const serverUrl = (
    process.env.GITHUB_SERVER_URL || "https://github.com"
  ).replace(/\/+$/, "");
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${serverUrl}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

function git(args: string[], withAuth = false): string {
  return run(
    "git",
    ["-c", "core.hooksPath=/dev/null", ...args],
    withAuth ? gitAuthEnv() : undefined,
  );
}

function fetchBranch(ref: string, defaultBranch: string): string | null {
  assertSafeRef(ref);
  if (ref === defaultBranch) {
    try {
      return git([
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${ref}`,
      ]).trim();
    } catch {
      // Fall through to fetch.
    }
  }
  try {
    git(
      [
        "fetch",
        "--no-tags",
        "origin",
        "--",
        `+refs/heads/${ref}:refs/remotes/origin/${ref}`,
      ],
      true,
    );
    return git(["rev-parse", "--verify", `refs/remotes/origin/${ref}`]).trim();
  } catch {
    return null;
  }
}

function fetchPrHead(prNumber: number): { fullSha: string; shortSha: string } {
  const localRef = `refs/branchstat-pr/${prNumber}`;
  git(
    [
      "fetch",
      "--no-tags",
      "origin",
      "--",
      `+refs/pull/${prNumber}/head:${localRef}`,
    ],
    true,
  );
  const fullSha = git(["rev-parse", localRef]).trim();
  const shortSha = git(["rev-parse", "--short", localRef]).trim();
  return { fullSha, shortSha };
}

function runBranchstat(
  scriptPath: string,
  shortSha: string,
  baseRef: string,
  repro: string,
): string {
  assertSafeRef(baseRef);
  return run(
    "bash",
    [scriptPath, "--md", "--of", shortSha, `origin/${baseRef}`],
    {
      ...process.env,
      BRANCHSTAT_REPRO: repro,
    },
  );
}

interface RawGhPr {
  number: number;
  state?: string;
  base?: { ref?: string; sha?: string };
  head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null };
}

function toOpenPr(raw: RawGhPr, repo: string): OpenPr | null {
  if (
    !raw ||
    typeof raw.number !== "number" ||
    !raw.base?.ref ||
    !raw.head?.ref
  ) {
    return null;
  }
  return {
    number: raw.number,
    baseRef: raw.base.ref,
    baseSha: raw.base.sha ?? "",
    headRef: raw.head.ref,
    headSha: raw.head.sha ?? "",
    sameRepo: raw.head.repo?.full_name === repo,
  };
}

function listOpenPrs(repo: string): OpenPr[] {
  const raw = run("gh", [
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/pulls?state=open&per_page=100`,
  ]);
  const pages = JSON.parse(raw) as RawGhPr[][];
  const prs: OpenPr[] = [];
  for (const page of pages) {
    if (!Array.isArray(page)) continue;
    for (const item of page) {
      const pr = toOpenPr(item, repo);
      if (pr) prs.push(pr);
    }
  }
  return prs;
}

function getLivePr(
  repo: string,
  prNumber: number,
): (OpenPr & { state: string }) | null {
  const raw = JSON.parse(
    run("gh", ["api", `repos/${repo}/pulls/${prNumber}`]),
  ) as RawGhPr;
  const pr = toOpenPr(raw, repo);
  if (!pr) return null;
  return { ...pr, state: raw.state ?? "open" };
}

function findStickyComment(
  repo: string,
  prNumber: number,
  marker: string,
): { id: number; body: string } | null {
  const raw = run("gh", [
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/issues/${prNumber}/comments?per_page=100`,
  ]);
  const pages = JSON.parse(raw) as Array<
    Array<{ id: number; body?: string; user?: { login?: string } }>
  >;
  for (const page of pages) {
    if (!Array.isArray(page)) continue;
    for (const c of page) {
      if (
        c.user?.login === "github-actions[bot]" &&
        typeof c.body === "string" &&
        c.body.startsWith(marker)
      ) {
        return { id: c.id, body: c.body };
      }
    }
  }
  return null;
}

function upsertStickyComment(
  repo: string,
  prNumber: number,
  existingId: number | null,
  body: string,
  tmpDir: string,
): void {
  const bodyFile = join(tmpDir, `comment-${prNumber}.md`);
  writeFileSync(bodyFile, body, "utf8");
  if (existingId !== null) {
    run("gh", [
      "api",
      "--method",
      "PATCH",
      `repos/${repo}/issues/comments/${existingId}`,
      "-F",
      `body=@${bodyFile}`,
    ]);
  } else {
    run("gh", [
      "api",
      "--method",
      "POST",
      `repos/${repo}/issues/${prNumber}/comments`,
      "-F",
      `body=@${bodyFile}`,
    ]);
  }
}

function processPr(options: {
  repo: string;
  prNumber: number;
  baseRef: string;
  defaultBranch: string;
  openPrs: readonly OpenPr[];
  scriptPath: string;
  repro: string;
  marker: string;
  enableStack: boolean;
  tmpDir: string;
  isChildRefresh: boolean;
}): void {
  const {
    repo,
    prNumber,
    defaultBranch,
    openPrs,
    scriptPath,
    repro,
    marker,
    enableStack,
    tmpDir,
    isChildRefresh,
  } = options;
  let baseRef = options.baseRef;

  const existing = findStickyComment(repo, prNumber, marker);
  // Child refreshes only update an existing sticky comment so concurrent `opened` runs never double-POST.
  if (isChildRefresh && !existing) {
    console.log(
      `Skipping child PR #${prNumber}: no existing branchstat comment yet.`,
    );
    return;
  }

  let baseSha = fetchBranch(baseRef, defaultBranch);
  if (!baseSha) {
    const live = getLivePr(repo, prNumber);
    if (!live || live.state !== "open") {
      console.log(
        `Skipping PR #${prNumber}: base branch ${baseRef} is gone and PR is not open.`,
      );
      return;
    }
    if (live.baseRef !== baseRef) {
      baseRef = live.baseRef;
      baseSha = fetchBranch(baseRef, defaultBranch);
    }
    if (!baseSha) {
      console.log(
        `Skipping PR #${prNumber}: base branch ${baseRef} could not be fetched.`,
      );
      return;
    }
  }

  const stack: StackContext = enableStack
    ? resolveStack(prNumber, baseRef, openPrs, defaultBranch)
    : { ancestors: [], rootBase: baseRef, isStacked: false };

  let rootSha = baseSha;
  if (stack.isStacked) {
    const fetchedRoot = fetchBranch(stack.rootBase, defaultBranch);
    if (fetchedRoot) {
      rootSha = fetchedRoot;
    } else {
      console.log(
        `Warning: stack root ${stack.rootBase} unavailable for PR #${prNumber}; falling back to slice only.`,
      );
      stack.isStacked = false;
    }
  }

  const { fullSha: headSha, shortSha } = fetchPrHead(prNumber);
  const chain = stack.isStacked
    ? `${stack.rootBase}:${stack.ancestors.map((p) => p.number).join(",")}:${prNumber}`
    : `${baseRef}:${prNumber}`;
  const metaLine = formatMeta({
    baseSha: baseSha.slice(0, 12),
    headSha: headSha.slice(0, 12),
    rootBase: stack.rootBase,
    rootSha: rootSha.slice(0, 12),
    chain,
  });

  if (isChildRefresh && existing && existing.body.includes(metaLine)) {
    console.log(
      `Skipping child PR #${prNumber}: comment already matches ${metaLine}.`,
    );
    return;
  }

  const sliceMd = runBranchstat(scriptPath, shortSha, baseRef, repro);
  const cumulativeMd = stack.isStacked
    ? runBranchstat(scriptPath, shortSha, stack.rootBase, repro)
    : null;
  const body = assembleComment(
    sliceMd,
    cumulativeMd,
    prNumber,
    stack,
    metaLine,
    marker,
  );

  if (isChildRefresh) {
    // Re-check live head SHA so a parent's run never overwrites a child's newer push.
    const live = getLivePr(repo, prNumber);
    if (!live || live.state !== "open" || live.headSha !== headSha) {
      console.log(
        `Skipping child PR #${prNumber}: head moved while computing.`,
      );
      return;
    }
  }

  upsertStickyComment(repo, prNumber, existing?.id ?? null, body, tmpDir);
  console.log(
    `Updated branchstat comment on PR #${prNumber} (${isChildRefresh ? "child refresh" : "trigger"}, base=${baseRef}${stack.isStacked ? `, root=${stack.rootBase}` : ""}).`,
  );
}

function main(): void {
  const prRaw = process.env.PR ?? "";
  if (!/^[0-9]+$/.test(prRaw)) {
    throw new Error(`Invalid PR number: ${prRaw}`);
  }
  const prNumber = Number(prRaw);
  const eventAction = process.env.EVENT_ACTION ?? "";
  const payloadBaseRef = process.env.PAYLOAD_BASE_REF ?? "";
  const baseOverride = (process.env.BRANCHSTAT_BASE_OVERRIDE ?? "").trim();
  const repro = (process.env.BRANCHSTAT_REPRO ?? "").trim() || "/branchstat";
  const marker = (process.env.BRANCHSTAT_MARKER ?? "").trim() || DEFAULT_MARKER;
  const enableStack = process.env.BRANCHSTAT_STACK !== "false" && !baseOverride;
  const defaultBranch = process.env.DEFAULT_BRANCH ?? "main";
  const repo = process.env.GH_REPO ?? "";
  const scriptPath =
    process.env.BRANCHSTAT_SCRIPT ||
    join(dirname(fileURLToPath(import.meta.url)), "branchstat.sh");

  if (!repo || !defaultBranch) {
    throw new Error(
      "Missing required environment variables (GH_REPO, DEFAULT_BRANCH).",
    );
  }

  // Always resolve the live PR from the GitHub API rather than trusting the event payload's
  // `base.ref`: GitHub can keep sending the pre-retarget base across subsequent `synchronize`
  // events on stacked PRs.
  const liveTrigger = getLivePr(repo, prNumber);
  if (!liveTrigger) {
    throw new Error(`Could not load PR #${prNumber} from GitHub API.`);
  }
  if (liveTrigger.state !== "open") {
    console.log(
      `Skipping PR #${prNumber}: PR is ${liveTrigger.state}, not open.`,
    );
    return;
  }

  const baseRef = baseOverride || liveTrigger.baseRef;
  if (
    !baseOverride &&
    payloadBaseRef &&
    liveTrigger.baseRef !== payloadBaseRef
  ) {
    console.log(
      `::warning::Event payload base '${payloadBaseRef}' differs from live API base '${liveTrigger.baseRef}' — measuring against live API`,
    );
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "branchstat-"));
  try {
    const openPrs = enableStack ? listOpenPrs(repo) : [];
    if (enableStack) {
      const triggerIdx = openPrs.findIndex((p) => p.number === prNumber);
      const syncedTrigger: OpenPr = {
        number: prNumber,
        baseRef,
        baseSha: liveTrigger.baseSha,
        headRef: liveTrigger.headRef,
        headSha: liveTrigger.headSha,
        sameRepo: liveTrigger.sameRepo,
      };
      if (triggerIdx >= 0) openPrs[triggerIdx] = syncedTrigger;
      else openPrs.push(syncedTrigger);
    }

    processPr({
      repo,
      prNumber,
      baseRef,
      defaultBranch,
      openPrs,
      scriptPath,
      repro,
      marker,
      enableStack,
      tmpDir,
      isChildRefresh: false,
    });

    // Refresh open stacked child/descendant PRs targeting this PR's branch.
    // - `synchronize`: direct children (their base branch just moved).
    // - `opened`/`reopened`/`edited`: transitive descendants (their stack ancestor chain changed).
    if (enableStack && liveTrigger.sameRepo && liveTrigger.headRef) {
      const transitive = eventAction !== "synchronize";
      const children = findChildPrs(
        prNumber,
        liveTrigger.headRef,
        liveTrigger.sameRepo,
        openPrs,
        transitive,
      );
      for (const child of children) {
        try {
          const liveChild = getLivePr(repo, child.number);
          if (!liveChild || liveChild.state !== "open") continue;
          processPr({
            repo,
            prNumber: child.number,
            baseRef: liveChild.baseRef,
            defaultBranch,
            openPrs,
            scriptPath,
            repro,
            marker,
            enableStack,
            tmpDir,
            isChildRefresh: true,
          });
        } catch (err) {
          console.error(
            `Warning: failed to refresh child PR #${child.number}:`,
            err,
          );
        }
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    main();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}
