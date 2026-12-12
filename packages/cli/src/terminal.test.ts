import { describe, expect, test } from "vite-plus/test";
import { browserOpenCommand, isInteractive } from "./terminal";

describe("browserOpenCommand", () => {
  const url = "https://write.subtopik.com/connect#port=50001&code=123456";

  test.each([
    ["darwin", "open", [url]],
    ["linux", "xdg-open", [url]],
    ["win32", "rundll32", ["url.dll,FileProtocolHandler", url]],
  ] as const)("passes the URL as one argument on %s", (platform, command, args) => {
    expect(browserOpenCommand(url, platform)).toEqual({ command, args });
  });
});

describe("isInteractive", () => {
  test("requires both input and output to be terminals", () => {
    expect(isInteractive({ isTTY: true }, { isTTY: true })).toBe(true);
    expect(isInteractive({ isTTY: false }, { isTTY: true })).toBe(false);
    expect(isInteractive({}, { isTTY: true })).toBe(false);
    expect(isInteractive({ isTTY: true }, {})).toBe(false);
  });
});
