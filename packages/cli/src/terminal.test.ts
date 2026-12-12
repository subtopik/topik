import { describe, expect, test } from "vite-plus/test";
import { browserOpenCommand, isInteractive, openBrowser } from "./terminal";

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

describe("openBrowser", () => {
  const url = "https://write.subtopik.com/connect#port=50001";
  const node = (script: string) => ({ command: process.execPath, args: ["-e", script] });

  test("reports an opener that exits successfully as opened", async () => {
    expect(await openBrowser(url, { opener: node("process.exit(0)") })).toBe(true);
  });

  test("reports an opener that starts and then fails as not opened", async () => {
    expect(await openBrowser(url, { opener: node("process.exit(3)") })).toBe(false);
  });

  test("reports a missing opener as not opened", async () => {
    expect(
      await openBrowser(url, { opener: { command: "topik-missing-opener", args: [url] } }),
    ).toBe(false);
  });

  test("does not wait for an opener that keeps running", async () => {
    const opener = node("setTimeout(() => {}, 5000)");
    expect(await openBrowser(url, { opener, settleMs: 50 })).toBe(true);
  });
});
