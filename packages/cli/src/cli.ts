#!/usr/bin/env node

import { run, type BroCliEvent } from "@drizzle-team/brocli";
import { version } from "../package.json";
import { compile } from "./compile";
import { dev } from "./dev";
import { formatPublicCliError } from "./errors";
import { format } from "./format";
import { init } from "./init";
import { lint } from "./lint";
import { migrate } from "./migrate";
import { validate } from "./validate";

/**
 * Route command handler failures through the public error formatter. brocli
 * catches handler errors itself, so without this theme it would print raw
 * `error.message` values (absolute paths, system error text) and exit 1.
 */
async function theme(event: BroCliEvent): Promise<boolean> {
  if (event.type === "error" && event.violation === "unknown_error") {
    console.error(formatPublicCliError(event.error));
    // brocli exits next, which would cut off a long report that a pipe has not taken yet.
    await Promise.all([flush(process.stdout), flush(process.stderr)]);
    return true;
  }
  return false;
}

/** Wait for earlier writes, or for the reader to close the pipe. */
function flush(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    stream.once("error", () => resolve());
    stream.write("", () => resolve());
  });
}

try {
  await run([compile, dev, format, init, lint, migrate, validate], {
    name: "topik",
    description: "Topik CLI",
    version,
    theme,
  });
} catch (error) {
  console.error(formatPublicCliError(error));
  process.exitCode = 1;
}
