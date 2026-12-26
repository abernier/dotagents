import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assembleComment,
  assertSafeRef,
  escapeHtml,
  findChildPrs,
  formatMeta,
  resolveStack,
  type OpenPr,
} from "./branchstat.ci.mts";

const STACK: OpenPr[] = [
  {
    number: 736,
    baseRef: "next",
    baseSha: "aaa",
    headRef: "na/01",
    headSha: "bbb",
    sameRepo: true,
  },
  {
    number: 737,
    baseRef: "na/01",
    baseSha: "bbb",
    headRef: "na/02",
    headSha: "ccc",
    sameRepo: true,
  },
  {
    number: 738,
    baseRef: "na/02",
    baseSha: "ccc",
    headRef: "na/03",
    headSha: "ddd",
    sameRepo: true,
  },
  {
    number: 739,
    baseRef: "na/03",
    baseSha: "ddd",
    headRef: "na/04",
    headSha: "eee",
    sameRepo: true,
  },
  {
    number: 999,
    baseRef: "next",
    baseSha: "aaa",
    headRef: "na/01",
    headSha: "zzz",
    sameRepo: false,
  },
];

describe("branchstat CI stack resolution", () => {
  it("marks bottom PR targeting default branch as not stacked", () => {
    const s = resolveStack(736, "next", STACK, "next");
    assert.equal(s.isStacked, false);
    assert.deepEqual(s.ancestors, []);
    assert.equal(s.rootBase, "next");
  });

  it("walks same-repo ancestors bottom-to-top and ignores fork head collisions", () => {
    const s = resolveStack(739, "na/03", STACK, "next");
    assert.equal(s.isStacked, true);
    assert.deepEqual(
      s.ancestors.map((p) => p.number),
      [736, 737, 738],
    );
    assert.equal(s.rootBase, "next");
  });

  it("terminates cleanly on cyclic base/head refs", () => {
    const cyclic: OpenPr[] = [
      {
        number: 1,
        baseRef: "b",
        baseSha: "1",
        headRef: "a",
        headSha: "2",
        sameRepo: true,
      },
      {
        number: 2,
        baseRef: "a",
        baseSha: "2",
        headRef: "b",
        headSha: "1",
        sameRepo: true,
      },
    ];
    const s = resolveStack(1, "b", cyclic, "next");
    assert.deepEqual(
      s.ancestors.map((p) => p.number),
      [2],
    );
  });

  it("finds direct children on synchronize and transitive descendants on retarget, ignoring forks", () => {
    assert.deepEqual(
      findChildPrs(736, "na/01", true, STACK, false).map((p) => p.number),
      [737],
    );
    assert.deepEqual(
      findChildPrs(736, "na/01", true, STACK, true).map((p) => p.number),
      [737, 738, 739],
    );
    assert.deepEqual(findChildPrs(999, "na/01", false, STACK, true), []);
  });
});

describe("branchstat CI comment assembly", () => {
  const sliceMd = [
    "## Branch size — net diff by bucket",
    "",
    "**+681 net lines of source** (-3282 net net, new files left out) · tests +226 · config +0",
    "",
    "`origin/na/03` → `6db1dc5e` · 27 files changed",
    "",
    "```text",
    "  source +4240 ~47 -3559 +681 -3282",
    "```",
    "",
    "<details><summary>Per module — src</summary>\n\n```text\n  src\n```\n\n</details>",
    "",
    "<sub>The total above is the whole diff, as GitHub counts it.</sub>",
    "",
    "---",
    "",
    "<sub>Reproduce locally with `/branchstat`.</sub>",
    "",
    "<sub>Data for `6db1dc5e`.</sub>",
  ].join("\n");

  const cumMd = [
    "## Branch size — net diff by bucket",
    "",
    "**+7334 net lines of source** (+537 net net, new files left out) · tests +791 · config +0",
    "",
    "`origin/next` → `6db1dc5e` · 65 files changed",
    "",
    "```text",
    "  source +9199 ~515 -1865 +7334 +537",
    "```",
    "",
    "<details><summary>Per module — 4 modules</summary>\n\n```text\n  mobile\n```\n\n</details>",
    "",
    "<sub>The total above is the whole diff, as GitHub counts it.</sub>",
    "",
    "---",
    "",
    "<sub>Reproduce locally with `/branchstat`.</sub>",
  ].join("\n");

  it("assembles stacked comment with breadcrumb, collapsible cumulative diff, and single footer/disclaimer", () => {
    const stack = resolveStack(739, "na/03", STACK, "next");
    const meta = formatMeta({
      baseSha: "111",
      headSha: "222",
      rootBase: "next",
      rootSha: "333",
      chain: "next:736,737,738:739",
    });
    const out = assembleComment(
      sliceMd,
      cumMd,
      739,
      stack,
      meta,
      "<!-- pine-branchstat -->",
    );

    assert.ok(
      out.startsWith("<!-- pine-branchstat -->\n<!-- branchstat-meta "),
    );
    assert.ok(
      out.includes("Stacked on `next` → #736 → #737 → #738 → **#739**"),
    );
    assert.ok(
      out.includes(
        "<details><summary>Cumulative stack vs <code>origin/next</code> — +7334 net lines of source (+537 net net, new files left out) · tests +791 · config +0</summary>",
      ),
    );
    assert.ok(out.includes("`/branchstat origin/next`"));
    assert.equal(out.match(/## Branch size/g)?.length, 1);
    assert.equal(out.match(/The total above is the whole diff/g)?.length, 1);
    assert.equal(out.match(/\n---\n/g)?.length, 1);
  });

  it("leaves non-stacked comment free of stack sections", () => {
    const stack = resolveStack(736, "next", STACK, "next");
    const meta = formatMeta({
      baseSha: "111",
      headSha: "222",
      rootBase: "next",
      rootSha: "111",
      chain: "next:736",
    });
    const out = assembleComment(sliceMd, null, 736, stack, meta);
    assert.ok(out.startsWith("<!-- branchstat -->\n<!-- branchstat-meta "));
    assert.ok(!out.includes("Stacked on"));
    assert.ok(!out.includes("Cumulative stack"));
  });

  it("handles empty slice diff with non-empty cumulative stack", () => {
    const stack = resolveStack(739, "na/03", STACK, "next");
    const meta = formatMeta({
      baseSha: "111",
      headSha: "222",
      rootBase: "next",
      rootSha: "333",
      chain: "next:736,737,738:739",
    });
    const emptySlice =
      "## Branch size — net diff by bucket\n\nNo changes against `origin/na/03`.";
    const out = assembleComment(emptySlice, cumMd, 739, stack, meta);
    assert.ok(out.includes("No changes against `origin/na/03`."));
    assert.ok(out.includes("Cumulative stack vs <code>origin/next</code>"));
  });

  it("escapes HTML and rejects unsafe git refs", () => {
    assert.equal(escapeHtml('a<b&c>"d'), "a&lt;b&amp;c&gt;&quot;d");
    assert.doesNotThrow(() => assertSafeRef("native-access/03-clients-native"));
    assert.doesNotThrow(() => assertSafeRef("dependabot/npm/@types/node"));
    assert.throws(() => assertSafeRef("-evil"));
    assert.throws(() => assertSafeRef("a..b"));
    assert.throws(() => assertSafeRef("a@{0}"));
    assert.throws(() => assertSafeRef("a b"));
  });
});
