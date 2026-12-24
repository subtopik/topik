import { expect, test } from "vite-plus/test";
import { terminalLine, terminalLines } from "./terminal-text";

test("shows characters that act on a terminal as escapes", () => {
  expect(terminalLine("a\u001b[31m\r\n\tb\u009b\u202e\u2028c")).toBe(
    String.raw`a\u001b[31m\r\n\tb\u009b\u202e\u2028c`,
  );
  expect(terminalLine("Übersicht 日本語 👩‍💻 → a.md")).toBe("Übersicht 日本語 👩‍💻 → a.md");
});

test("keeps the line breaks and tabs of longer text", () => {
  expect(terminalLines("+a\tb\r\n+\u001b[2K\n")).toBe("+a\tb\\r\n+\\u001b[2K\n");
});
