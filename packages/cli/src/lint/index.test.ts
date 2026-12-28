import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { PublicCompileError } from "@topik/core";
import { CliError } from "../errors";
import { PORTABLE_READS_NOTICE } from "../file-safety";
import { lint, lintJsonReport } from "./index";

type LintCommand = {
  handler?: (options: {
    dir: string;
    links: "error" | "warning" | "off";
    json?: boolean;
  }) => Promise<void>;
};

describe("lint command", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "topik-cli-lint-"));
    await writeFile(
      join(dir, ".topik.yaml"),
      JSON.stringify({
        version: 1,
        namespace: "cli-lint-fixture",
        sources: [{ kind: "wiki", config: "wiki.yaml" }],
      }),
    );
    await writeFile(join(dir, "wiki.yaml"), "id: docs\ntitle: Docs\nnavigation:\n  - intro\n");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  test("passes valid source content without writing output", async () => {
    await writeFile(join(dir, "intro.md"), "# Intro\n\n[Section](#section)\n\n## Section\n");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await expect((lint as LintCommand).handler?.({ dir, links: "error" })).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledWith("Lint passed");
  });

  test("fails for unresolved links in error mode", async () => {
    await writeFile(join(dir, "intro.md"), "# Intro\n\n[Missing](/missing)\n");
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect((lint as LintCommand).handler?.({ dir, links: "error" })).rejects.toBeInstanceOf(
      CliError,
    );
  });

  test("reports unresolved links as warnings when configured", async () => {
    await writeFile(join(dir, "intro.md"), "# Intro\n\n[Missing](/missing)\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await expect(
      (lint as LintCommand).handler?.({ dir, links: "warning" }),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("link-page-not-found"));
    expect(log).toHaveBeenCalledWith("Lint passed with 1 warning(s)");
  });

  test("--json prints one report on stdout and keeps the failing exit", async () => {
    await writeFile(join(dir, "intro.md"), "# Intro\n\n[Missing](/missing)\n");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      (lint as LintCommand).handler?.({ dir, links: "error", json: true }),
    ).rejects.toMatchObject({ id: "lint-failed" });

    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
      diagnostics: [
        {
          file: "intro.md",
          line: 3,
          lines: [3],
          column: 1,
          id: "link-page-not-found",
          severity: "error",
          message: "Internal link target page was not found.",
        },
      ],
      errors: 1,
      warnings: 0,
    });
    // Native macOS and Windows runs print only the portable-read notice on stderr.
    expect(error.mock.calls.filter(([line]) => line !== PORTABLE_READS_NOTICE)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("--json reports a missing page with the other problems", async () => {
    // intro.md is missing, so the Wiki source fails; lint still reports it in the report.
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      (lint as LintCommand).handler?.({ dir, links: "error", json: true }),
    ).rejects.toMatchObject({ id: "lint-failed" });

    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
      // The location is the navigation entry, not a file, so it stays in the message.
      diagnostics: [
        {
          lines: [],
          id: "wiki-page-not-found",
          severity: "error",
          message:
            ".topik.yaml sources[0] (wiki) intro: A configured Wiki page file was not found.",
        },
      ],
      errors: 1,
      warnings: 0,
    });
  });

  test("--json still prints one report when the manifest cannot be loaded", async () => {
    await rm(join(dir, ".topik.yaml"));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      (lint as LintCommand).handler?.({ dir, links: "error", json: true }),
    ).rejects.toMatchObject({ id: "manifest-required" });

    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      diagnostics: [{ lines: [], id: "manifest-required", severity: "error" }],
      errors: 1,
      warnings: 0,
    });
  });

  test("prints a missing image with the page that uses it, alongside content errors", async () => {
    await writeFile(
      join(dir, "wiki.yaml"),
      "id: docs\ntitle: Docs\nnavigation:\n  - intro\n  - other\n",
    );
    await writeFile(
      join(dir, "intro.md"),
      '# Intro\n\n{% callout variant="bad" %}\nX\n{% /callout %}\n',
    );
    await writeFile(join(dir, "other.md"), "# Other\n\n![Diagram](diagram.png)\n");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect((lint as LintCommand).handler?.({ dir, links: "error" })).rejects.toMatchObject({
      id: "lint-failed",
    });

    const lines = error.mock.calls.map(([line]) => String(line));
    expect(lines).toContain(
      "other.md: diagram.png: An image or download could not be compiled (TOPIK_ASSET_FILE_MISSING).",
    );
    expect(
      lines.some((line) => line.startsWith("intro.md:3:1 error attribute-value-invalid")),
    ).toBe(true);
    expect(lines).toContain("2 lint error(s)");
  });

  test("counts a missing image once per page that uses it, in text and --json", async () => {
    await writeFile(
      join(dir, "wiki.yaml"),
      "id: docs\ntitle: Docs\nnavigation:\n  - intro\n  - other\n",
    );
    await writeFile(join(dir, "intro.md"), "# Intro\n\n![Diagram](diagram.png)\n");
    await writeFile(join(dir, "other.md"), "# Other\n\n![Diagram](diagram.png)\n");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect((lint as LintCommand).handler?.({ dir, links: "error" })).rejects.toMatchObject({
      id: "lint-failed",
    });
    expect(error.mock.calls.map(([line]) => String(line))).toContain("2 lint error(s)");

    await expect(
      (lint as LintCommand).handler?.({ dir, links: "error", json: true }),
    ).rejects.toMatchObject({ id: "lint-failed" });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ errors: 2 });
  });

  test("--json reports warnings and passes", async () => {
    await writeFile(join(dir, "intro.md"), "# Intro\n\n[Missing](/missing)\n");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      (lint as LintCommand).handler?.({ dir, links: "warning", json: true }),
    ).resolves.toBeUndefined();

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      diagnostics: [{ id: "link-page-not-found", severity: "warning" }],
      errors: 0,
      warnings: 1,
    });
  });

  test("lintJsonReport includes the component context of a diagnostic", () => {
    expect(
      lintJsonReport([
        {
          id: "attribute-value-invalid",
          type: "tag",
          level: "error",
          message: "",
          lines: [3],
          tag: "callout",
          attribute: "variant",
          expected: ["info", "tip"],
        },
      ]).diagnostics,
    ).toEqual([
      {
        line: 3,
        lines: [3],
        id: "attribute-value-invalid",
        severity: "error",
        message: "An attribute has an invalid value.",
        tag: "callout",
        attribute: "variant",
        expected: ["info", "tip"],
      },
    ]);
  });

  test("lintJsonReport keeps the column and omits unknown fields", () => {
    expect(
      lintJsonReport([
        {
          id: "parse-error",
          type: "document",
          level: "critical",
          message: "",
          lines: [2],
          column: 5,
        },
        { id: "parse-error", type: "document", level: "error", message: "", lines: [] },
      ]).diagnostics,
    ).toEqual([
      {
        line: 2,
        lines: [2],
        column: 5,
        id: "parse-error",
        severity: "critical",
        message: "Content could not be parsed.",
      },
      { lines: [], id: "parse-error", severity: "error", message: "Content could not be parsed." },
    ]);
  });

  test("lintJsonReport names an unreadable directory in the message, not as a file", () => {
    const error = new PublicCompileError("directory-read-failed", "blog/drafts.v1");
    const [diagnostic] = lintJsonReport([], [{ error }]).diagnostics;
    expect(diagnostic).toMatchObject({ id: "directory-read-failed", severity: "error" });
    expect(diagnostic).not.toHaveProperty("file");
    expect(diagnostic.message).toContain("blog/drafts.v1");
  });

  test("lintJsonReport counts a malformed level as the error it reports", () => {
    expect(
      lintJsonReport([
        {
          id: "parse-error",
          type: "document",
          level: "fatal" as never,
          message: "",
          lines: [],
        },
      ]),
    ).toMatchObject({ diagnostics: [{ severity: "error" }], errors: 1, warnings: 0 });
  });
});
