import { lstat, open, readFile, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_INSTRUCTIONS_FILENAME, replaceFile } from "./format";

export { AGENT_INSTRUCTIONS_FILENAME };
export const AGENT_INSTRUCTIONS_START_MARKER = "<!--TOPIK START-->";
export const AGENT_INSTRUCTIONS_END_MARKER = "<!--TOPIK END-->";

/**
 * The section Topik owns in a project's `AGENTS.md`. The text is the same however the CLI was
 * started, so `topik migrate` changes a file only when a newer CLI ships a different section.
 */
export const AGENT_INSTRUCTIONS = `${AGENT_INSTRUCTIONS_START_MARKER}

# Writing Topik content

This project uses [Topik](https://github.com/subtopik/topik), a toolkit for educational content written in Topik Markdown. The \`topik\` command formats, lints, compiles and previews it. Run \`topik --help\` to list the commands and \`topik <command> --help\` for the options of one command.

The guides for the installed version are local at \`node_modules/@topik/cli/docs\` when \`@topik/cli\` is a dependency of this project. They are online at https://github.com/subtopik/topik/tree/main/docs. Start with \`content/content-design.md\` for the Markdown syntax and \`resources/index.md\` for the project layout.

## Checklist

- Run \`topik format <file>\` on the Markdown files you changed.
- Run \`topik lint\` to check content and links without writing output.
- Run \`topik compile --validate\` before publishing the compiled resources.
- Run \`topik migrate\` after upgrading \`@topik/cli\` to update this section.

${AGENT_INSTRUCTIONS_END_MARKER}
`;

/**
 * Replace the section between the markers in `existing` with the one in `incoming`. Returns
 * `undefined` unless `existing` holds exactly one start marker followed by exactly one end
 * marker, so text outside the section is never touched and a damaged section is left alone.
 */
export function replaceAgentInstructionsSection(
  existing: string,
  incoming: string = AGENT_INSTRUCTIONS,
): string | undefined {
  const target = markedRange(existing);
  const source = markedRange(incoming);
  if (target === undefined || source === undefined) return undefined;
  const section = incoming.slice(source.start, source.end);
  // Keep the file's line endings: a CRLF file gets a CRLF section.
  const current = existing.slice(target.start, target.end);
  const eol = (current.includes("\n") ? current : existing).includes("\r\n") ? "\r\n" : "\n";
  return (
    existing.slice(0, target.start) + section.replace(/\r?\n/gu, eol) + existing.slice(target.end)
  );
}

function markedRange(text: string): { start: number; end: number } | undefined {
  const start = text.indexOf(AGENT_INSTRUCTIONS_START_MARKER);
  const end = text.indexOf(AGENT_INSTRUCTIONS_END_MARKER);
  if (start === -1 || end === -1 || end < start) return undefined;
  if (text.indexOf(AGENT_INSTRUCTIONS_START_MARKER, start + 1) !== -1) return undefined;
  if (text.indexOf(AGENT_INSTRUCTIONS_END_MARKER, end + 1) !== -1) return undefined;
  return { start, end: end + AGENT_INSTRUCTIONS_END_MARKER.length };
}

/**
 * - `created`: there was no file; it now holds the section.
 * - `updated`: the marked section was replaced.
 * - `unchanged`: the marked section is current.
 * - `kept`: the file has no single marked section, is not valid UTF-8, or is not a regular
 *   file with a single link. It is left as it is.
 */
export type AgentInstructionsOutcome = "created" | "updated" | "unchanged" | "kept";

/** What `topik init` and `topik migrate` print for each outcome. */
export const AGENT_INSTRUCTIONS_OUTCOME_MESSAGES: Record<AgentInstructionsOutcome, string> = {
  created: `Created ${AGENT_INSTRUCTIONS_FILENAME}`,
  updated: `Updated the Topik section of ${AGENT_INSTRUCTIONS_FILENAME}`,
  unchanged: `${AGENT_INSTRUCTIONS_FILENAME} is up to date`,
  kept: `Kept ${AGENT_INSTRUCTIONS_FILENAME} as it is: it has no single section between the Topik markers, or it is not a regular file`,
};

/** The real path of a directory, or the path as given when text cannot name the real one. */
async function resolveDirectory(dir: string): Promise<string> {
  const bytes = await realpath(dir, { encoding: "buffer" }).catch(() => undefined);
  const path = bytes?.toString("utf8");
  // Bytes that are not UTF-8 decode to U+FFFD, which can be the name of another directory.
  return bytes && path && Buffer.from(path, "utf8").equals(bytes) ? path : dir;
}

/**
 * Create `AGENTS.md` in `dir`, or update the section Topik owns in an existing one. An existing
 * file is never followed through a link and is replaced through a temporary file, as
 * `topik format` replaces files. Throws when the file cannot be written.
 *
 * `dir` itself may be a symbolic link, because the user chose it. It is resolved for
 * `replaceFile`, which refuses a linked root.
 */
export async function writeAgentInstructions(dir: string): Promise<AgentInstructionsOutcome> {
  const path = join(dir, AGENT_INSTRUCTIONS_FILENAME);
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (info === undefined) {
    // Exclusive creation: a file or link that appears meanwhile is not followed or replaced.
    const handle = await open(path, "wx");
    try {
      await handle.writeFile(AGENT_INSTRUCTIONS);
      // A filesystem can report a failed write only when the file is closed.
      await handle.close();
    } catch (error) {
      // Do not leave a partly written file behind; this call created it.
      await handle.close().catch(() => undefined);
      await unlink(path).catch(() => undefined);
      throw error;
    }
    return "created";
  }
  // A hard-linked file is shared with another path; replacing it would split the two.
  if (!info.isFile() || info.nlink !== 1) return "kept";

  const bytes = await readFile(path);
  const existing = bytes.toString("utf8");
  // Bytes that are not valid UTF-8 would not survive the round trip through a string.
  if (!Buffer.from(existing, "utf8").equals(bytes)) return "kept";
  const updated = replaceAgentInstructionsSection(existing);
  if (updated === undefined) return "kept";
  if (updated === existing) return "unchanged";
  const replaced = await replaceFile(
    {
      root: await resolveDirectory(dir),
      path: AGENT_INSTRUCTIONS_FILENAME,
      label: AGENT_INSTRUCTIONS_FILENAME,
    },
    bytes,
    Buffer.from(updated, "utf8"),
  );
  // The file was a plain regular file a moment ago, so a refusal now is a failure to write
  // (for example a read-only directory) or a concurrent change, not a file to leave alone.
  if (!replaced) throw new Error(`${AGENT_INSTRUCTIONS_FILENAME} could not be replaced`);
  return "updated";
}
