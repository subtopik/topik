import { spawn } from "node:child_process";
import { styleText } from "node:util";

type Style = Parameters<typeof styleText>[0];
type Stream = NodeJS.WriteStream;

/**
 * Style text for one output stream. `styleText` drops the styling when the stream is not a
 * terminal and follows `NO_COLOR` and `FORCE_COLOR`, so piped output and logs stay plain.
 */
export function style(format: Style, text: string, stream: Stream = process.stdout): string {
  return styleText(format, text, { stream });
}

/** Whether a person is at the terminal: both input and output are interactive. */
export function isInteractive(
  input: { isTTY?: boolean } = process.stdin,
  output: { isTTY?: boolean } = process.stdout,
): boolean {
  return input.isTTY === true && output.isTTY === true;
}

/**
 * The command that opens a URL in the default browser. The URL is always one argument, never
 * parsed by a shell, so characters such as `&` in a fragment reach the browser unchanged. Other
 * users of the machine may see the arguments of a process, so the URL must not hold a secret.
 */
export function browserOpenCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32") {
    return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  }
  return { command: "xdg-open", args: [url] };
}

/**
 * Open a URL in the default browser without blocking the caller for long. Resolves false when
 * the opener cannot start or exits with an error, for example `xdg-open` without a browser, so
 * the caller can point to the URL. An opener still running after `settleMs` counts as opened.
 */
export function openBrowser(
  url: string,
  options: { opener?: { command: string; args: string[] }; settleMs?: number } = {},
): Promise<boolean> {
  const { command, args } = options.opener ?? browserOpenCommand(url);
  return new Promise((resolveOpened) => {
    let settled = false;
    const settle = (opened: boolean) => {
      if (settled) return;
      settled = true;
      resolveOpened(opened);
    };
    try {
      const child = spawn(command, args, { detached: true, stdio: "ignore" });
      child.once("error", () => settle(false));
      child.once("exit", (code) => settle(code === 0));
      child.once("spawn", () => {
        child.unref();
        setTimeout(() => settle(true), options.settleMs ?? 3000).unref();
      });
    } catch {
      settle(false);
    }
  });
}
