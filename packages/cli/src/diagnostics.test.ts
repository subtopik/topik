import { validateTopikContent } from "@topik/content";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  allAmbiguousDiagnosticFiles as ambiguousDiagnosticFiles,
  unsafeDiagnosticFiles,
} from "../../content/src/test-fixtures/diagnostic-files";
import { formatDiagnostic, formatPreviewDiagnostic, printDiagnostics } from "./diagnostics";

describe("CLI diagnostic serialization", () => {
  test("does not print malformed external reference text", () => {
    const sentinel = "PRIVATE_VALUE";
    const result = validateTopikContent(
      `{% card title="Unsafe" href="https://user:${sentinel}@[" /%}`,
    );
    const output = result.diagnostics.map(formatDiagnostic).join("\n");

    expect(output).not.toBe("");
    expect(output).not.toContain(sentinel);
    expect(output).not.toContain("https://user:");
  });

  test("prints the component, attribute and accepted values without the authored value", () => {
    const sentinel = "PRIVATE_VALUE";
    const result = validateTopikContent(`{% callout variant="${sentinel}" %}\nx\n{% /callout %}`, {
      file: "intro.md",
    });
    const output = result.diagnostics.map(formatDiagnostic).join("\n");

    expect(output).toBe(
      "intro.md:1:1 error attribute-value-invalid: An attribute has an invalid value. (tag: callout; attribute: variant; expected: info, tip, warning, danger)",
    );
    expect(output).not.toContain(sentinel);
  });

  test("re-applies stable link wording before CLI presentation", () => {
    const sentinel = "PRIVATE_VALUE";
    const output = formatDiagnostic({
      id: "link-page-not-found",
      type: "link",
      level: "error",
      message: `Missing /private-value?token=${sentinel}#${sentinel}`,
      lines: [2],
      file: "intro.md",
    });

    expect(output).toBe(
      "intro.md:2 error link-page-not-found: Internal link target page was not found.",
    );
    expect(output).not.toContain(sentinel);
    expect(output).not.toContain("private-value");
  });

  test("prints path:line:column when the column is known", () => {
    expect(
      formatDiagnostic({
        id: "link-page-not-found",
        type: "link",
        level: "error",
        message: "",
        lines: [2],
        column: 7,
        file: "intro.md",
      }),
    ).toBe("intro.md:2:7 error link-page-not-found: Internal link target page was not found.");
  });

  test("prints a malformed level to the stream of the level it shows", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      printDiagnostics([
        {
          id: "parse-error",
          type: "document",
          level: "fatal" as never,
          message: "",
          lines: [],
        },
      ]);

      expect(error.mock.calls).toEqual([
        ["content error parse-error: Content could not be parsed."],
      ]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("prints a preview diagnostic like a compile diagnostic", () => {
    expect(
      formatPreviewDiagnostic({
        id: "link-page-not-found",
        message: "Internal link target page was not found.",
        severity: "warning",
        location: { path: "intro.md", line: 2, column: 7 },
      }),
    ).toBe("intro.md:2:7 warning link-page-not-found: Internal link target page was not found.");
    expect(formatPreviewDiagnostic({ id: "compilation-failed", message: "Failed." })).toBe(
      "content error compilation-failed: Failed.",
    );
  });

  test.each(unsafeDiagnosticFiles)("sanitizes absolute path %s", (file) => {
    const output = formatDiagnostic({
      id: "test-diagnostic",
      type: "content",
      level: "error",
      message: "Invalid content",
      lines: [3],
      file,
    });

    expect(output).toBe("lesson.md:3 error test-diagnostic: Content validation failed.");
    expect(output).not.toMatch(
      /SENSITIVE_DIRECTORY|FILE_CREDENTIAL_SENTINEL|QUERY_SENTINEL|FRAGMENT_SENTINEL/u,
    );
  });

  test.each(["lesson.md", "guides/lesson.md", String.raw`guides\lesson.md`])(
    "preserves safe relative label %s",
    (file) => {
      expect(
        formatDiagnostic({
          id: "test-diagnostic",
          type: "content",
          level: "error",
          message: "Invalid content",
          lines: [],
          file,
        }),
      ).toBe(`${file} error test-diagnostic: Content validation failed.`);
    },
  );

  test.each(ambiguousDiagnosticFiles)("fails an ambiguous CLI label closed", (file) => {
    const output = formatDiagnostic({
      id: "test-diagnostic",
      type: "content",
      level: "error",
      message: "Invalid content",
      lines: [3],
      file,
    });

    expect(output).toBe("content:3 error test-diagnostic: Content validation failed.");
    expect(output).not.toMatch(
      /SENSITIVE_DIRECTORY|FILE_CREDENTIAL_SENTINEL|QUERY_SENTINEL|FRAGMENT_SENTINEL|%2F|%25/iu,
    );
  });
});
