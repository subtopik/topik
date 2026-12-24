#!/usr/bin/env node

import { resolve } from "node:path";
import { boolean, command, positional, run, type BroCliEvent } from "@drizzle-team/brocli";
import { version } from "../package.json";
import { migrationInputProblem, runMintlify, type RunSummary } from "./runner";
import { terminalLine, terminalLines } from "./terminal-text";

const MANIFEST_GUIDE_URL = "https://github.com/subtopik/topik/blob/main/docs/resources/manifest.md";

// File names, and messages that quote them, come from the directory being converted.
const printLine = (line: string) => console.log(terminalLine(line));
const printErrorLine = (line: string) => console.error(terminalLine(line));
/** The exact patch for a pipe or file; a terminal shows it without obeying its characters. */
const printPatch = (patch: string) =>
  process.stdout.write(process.stdout.isTTY ? terminalLines(patch) : patch);

const mintlify = command({
  name: "mintlify",
  desc: "Convert supported Mintlify components to Topik content tags",
  options: {
    dir: positional("path")
      .desc("Path to the Mintlify content directory, or to a single .md or .mdx file")
      .default("."),
    dryRun: boolean("dry-run").desc("Preview changes without writing files").default(false),
    diff: boolean("diff")
      .desc("Print a unified diff of the changes without writing files")
      .default(false),
    keepExtension: boolean("keep-extension")
      .desc("Keep .mdx file extension after conversion (default: rename to .md)")
      .default(false),
  },
  handler: async (options) => {
    const dir = resolve(options.dir);
    const problem = await migrationInputProblem(dir);
    if (problem !== undefined) {
      printErrorLine(problem);
      process.exit(1);
    }

    const diff = options.diff === true;
    let summary: RunSummary;
    try {
      summary = await runMintlify({
        dir,
        dryRun: options.dryRun,
        keepExtension: options.keepExtension,
        diff,
      });
    } catch (error) {
      // Such as a folder that cannot be read, whose path is in the message.
      printErrorLine(`✗ ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
      return;
    }

    const dry = options.dryRun || diff;
    // With --diff, stdout carries only the patch, so progress moves to stderr.
    const log = diff ? printErrorLine : printLine;
    for (const file of summary.files) {
      if (file.diff) printPatch(file.diff);
      const rename = file.newRelativePath ? ` → ${file.newRelativePath}` : "";
      if (file.changed && file.contentChanged)
        log(`  ${dry ? "would convert" : "converted"} ${file.relativePath}${rename}`);
      else if (file.changed)
        log(`  ${dry ? "would rename" : "renamed"} ${file.relativePath}${rename}`);
      else if (file.error !== undefined || file.warnings.length > 0) {
        const details = [
          ...(file.error !== undefined ? ["error"] : []),
          ...(file.warnings.length > 0 ? [`${file.warnings.length} warning(s)`] : []),
        ];
        log(`  skipped ${file.relativePath} (${details.join(", ")})`);
      }
    }
    const navigation = summary.navigation;
    if (navigation?.diff) printPatch(navigation.diff);
    if (navigation?.changed)
      log(`  ${dry ? "would write" : "wrote"} ${navigation.output} from ${navigation.source}`);

    let errors = 0;
    for (const file of summary.files) {
      if (file.error !== undefined) {
        printErrorLine(`✗ ${file.relativePath} — ${file.error}`);
        errors++;
      }
      for (const warning of file.warnings) {
        printErrorLine(
          `⚠ ${file.relativePath}:${warning.line}:${warning.column} — ${warning.message}`,
        );
      }
    }
    if (navigation?.error !== undefined) {
      printErrorLine(`✗ ${navigation.output} — ${navigation.error}`);
      errors++;
    }
    for (const warning of navigation?.warnings ?? [])
      printErrorLine(`⚠ ${navigation?.source} — ${warning}`);

    for (const notice of summary.notices) printErrorLine(`ℹ ${notice}`);
    if (navigation?.changed)
      printErrorLine(
        `ℹ topik lint needs a project manifest (.topik.yaml) that lists ${navigation.output} as a wiki source: ${MANIFEST_GUIDE_URL}`,
      );
    if (diff && (summary.files.some((file) => file.diff) || navigation?.diff))
      printErrorLine(
        "ℹ Paths in the patch are relative to the converted directory. In a Git repository, apply it from the repository root with git apply --directory=<path of that directory>",
      );

    const tense = dry ? "would convert" : "converted";
    log(`${errors === 0 ? "✓ " : ""}${tense} ${summary.filesChanged} file(s)`);
    if (summary.warnings > 0) {
      log(`⚠ ${summary.warnings} warning(s)`);
    }
    if (errors > 0) {
      printErrorLine(`✗ ${errors} file(s) failed`);
      process.exitCode = 1;
    }
  },
});

/**
 * brocli prints rejected arguments itself, and a shell pattern can turn file names into arguments.
 * Escape them in the event, then let brocli print its own message.
 */
function escapeArguments(event: BroCliEvent): boolean {
  if (event.type !== "error") return false;
  if (event.violation === "unknown_error") {
    printErrorLine(event.error instanceof Error ? event.error.message : String(event.error));
    return true;
  }
  if (event.violation === "unrecognized_args_error") {
    const [first, ...rest] = event.unrecognized;
    event.unrecognized = [terminalLine(first), ...rest.map(terminalLine)];
  } else if ("offender" in event) {
    if (typeof event.offender === "string") event.offender = terminalLine(event.offender);
    else {
      const { namePart, dataPart } = event.offender;
      event.offender = {
        namePart: namePart === undefined ? undefined : terminalLine(namePart),
        dataPart: dataPart === undefined ? undefined : terminalLine(dataPart),
      };
    }
  }
  return false;
}

await run([mintlify], {
  name: "topik-codemod",
  description: "Codemods for migrating content to Topik",
  version,
  theme: escapeArguments,
});
