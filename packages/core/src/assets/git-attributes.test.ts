import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { hasGitContentFilter, parseGitAttributes } from "./git-attributes";

const LFS = "*.json filter=lfs\n";
const PATH = "docs/package.json";

/** Attribute files by directory, whether `docs/package.json` is filtered, and why. */
const CASES: [label: string, files: Record<string, string>, filtered: boolean][] = [
  ["a plain rule", { "": LFS }, true],
  ["a later line", { "": `${LFS}package.json -filter\n` }, false],
  ["a deeper file", { "": LFS, docs: "*.json !filter\n" }, false],
  ["a deeper file that sets the filter", { "": "* -filter\n", docs: LFS }, true],
  ["an encoding", { "": "*.json working-tree-encoding=UTF-16\n" }, true],
  ["the last value on a line", { "": "*.json filter=lfs -filter\n" }, false],
  ["a value on an unset attribute", { "": `${LFS}*.json -filter=lfs\n` }, false],
  // Git drops the whole line for an invalid or reserved attribute name.
  ["a trailing comment", { "": `${LFS}package.json -filter # exception\n` }, true],
  ["a negative pattern", { "": `${LFS}!package.json -filter\n` }, true],
  ["a directory pattern", { "": "docs/ filter=lfs\n" }, false],
  ["a carriage return as a separator", { "": "*.json\rfilter=lfs\n" }, true],
  ["CRLF line endings", { "": "*.json filter=lfs\r\n" }, true],
  ["a nonbreaking space in a pattern", { "": `${LFS}\u00a0package.json -filter\n` }, true],
  ["a byte order mark", { "": `\ufeff${LFS}` }, true],
  [
    "a line at the length limit",
    { "": `${LFS}${"package.json -filter ".padEnd(2048, "x")}\n` },
    true,
  ],
  ["a line below the limit", { "": `${LFS}${"package.json -filter ".padEnd(2047, "x")}\n` }, false],
  ["a quoted pattern", { "": '"package\\056json" filter=lfs\n' }, true],
  ["a quoted pattern with a NUL", { "": '"package.json\\000other" filter=lfs\n' }, true],
  ["a quoted byte order mark", { "": `${LFS}"\\357\\273\\277package.json" -filter\n` }, true],
  ["an attribute right after a quote", { "": '"*.json"filter=lfs\n' }, true],
  ["a malformed quoted pattern", { "": '"package.json filter=lfs\n' }, false],
  ["a macro", { "": "*.json stored\n[attr]stored filter=lfs\n" }, true],
  ["a macro chain", { "": "[attr]a b\n[attr]b filter=lfs\n*.json a\n" }, true],
  ["a macro cycle", { "": "[attr]a b\n[attr]b a\n*.json a\n" }, false],
  ["an override of a macro", { "": "[attr]a filter=lfs\n*.json a\n*.json !filter\n" }, false],
  ["an unset macro", { "": "[attr]a filter=lfs\n*.json -a\n" }, false],
  ["a macro with a value", { "": "[attr]a filter=lfs\n*.json a=b\n" }, false],
  ["a macro switched off deeper", { "": "[attr]a filter=lfs\n*.json a\n", docs: "* -a\n" }, false],
  ["a redefined macro", { "": "[attr]a filter=lfs\n[attr]a text\n*.json a\n" }, false],
  ["a macro defined below the top", { docs: "[attr]a filter=lfs\n*.json a\n" }, false],
  ["the built-in macro", { "": "*.json binary\n" }, false],
  [
    "the built-in macro against a redefined attribute",
    { "": "[attr]text -filter\n* filter=lfs text\n*.json binary\n" },
    true,
  ],
  [
    "the built-in macro that blocks a filter",
    { "": "[attr]text filter=lfs\n* text\n*.json binary\n" },
    false,
  ],
  [
    "a final carriage return at the length limit",
    { "": `${LFS}${"package.json -filter".padEnd(2047)}\r` },
    true,
  ],
  [
    "a final CRLF at the length limit",
    { "": `${LFS}${"package.json -filter".padEnd(2047)}\r\n` },
    false,
  ],
];

describe("Git attributes", () => {
  test.each(CASES)("evaluates %s", (_label, files, filtered) => {
    const frames = ["", "docs"].map((directory) => ({
      rules: parseGitAttributes(Buffer.from(files[directory] ?? ""), directory === ""),
      path: directory === "" ? PATH : "package.json",
    }));
    expect(hasGitContentFilter(frames)).toBe(filtered);
  });

  test.skipIf(process.platform !== "linux")("Git agrees with every case", () => {
    const root = mkdtempSync(join(tmpdir(), "topik-git-attributes-"));
    // Developer and system configuration must not add attributes.
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ATTR_NOSYSTEM: "1",
    };
    try {
      for (const [index, [label, files, filtered]] of CASES.entries()) {
        const repository = join(root, String(index));
        execFileSync("/usr/bin/git", ["init", "-q", repository], { env });
        for (const [directory, text] of Object.entries(files)) {
          const file = join(repository, directory, ".gitattributes");
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, text);
        }
        const output = execFileSync(
          "/usr/bin/git",
          ["-C", repository, "check-attr", "filter", "working-tree-encoding", "--", PATH],
          { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        );
        const values = output
          .trim()
          .split("\n")
          .map((line) => line.split(": ").at(-1));
        const ineffective = values.every((value) => value === "unspecified" || value === "unset");
        expect(!ineffective, label).toBe(filtered);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Git reserves these names since 2.44, so an older Git would disagree.
  test("drops a line with a reserved name", () => {
    const rules = parseGitAttributes(Buffer.from(`${LFS}*.json builtin_x -filter\n`), true);
    expect(hasGitContentFilter([{ rules, path: PATH }])).toBe(true);
  });

  test("a long macro chain is evaluated in linear time", () => {
    const chain = Array.from({ length: 60_000 }, (_, index) => `[attr]m${index} m${index + 1}\n`);
    const source = `${chain.join("")}[attr]m60000 filter=lfs\n* m0\n`;
    const started = performance.now();
    const rules = parseGitAttributes(Buffer.from(source), true);
    expect(hasGitContentFilter([{ rules, path: PATH }])).toBe(true);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
