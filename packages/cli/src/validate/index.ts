import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { boolean, command, positional } from "@drizzle-team/brocli";
import { validateResourceContent, validateResourceGraph, validateResources } from "@topik/core";
import { isScalar, parseAllDocuments } from "yaml";
import { PublicCliError } from "../errors";
import {
  formatSkippedSymlink,
  formatUnreadableResourceFile,
  formatValidationFailure,
  safeFileLabel,
  toReadDiagnosticJson,
  toValidationDiagnosticJson,
  type LocatedValidationError,
  type ValidationCheck,
  type ValidationReportJson,
} from "../validation-output";

function parseJson(content: string): unknown {
  try {
    return JSON.parse(stripByteOrderMark(content));
  } catch {
    throw new PublicCliError("resource-json-invalid");
  }
}

function parseJsonl(content: string): unknown[] {
  return stripByteOrderMark(content)
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new PublicCliError("resource-jsonl-invalid");
      }
    });
}

/** Accept a leading UTF-8 byte order mark, as the YAML parser already does. */
function stripByteOrderMark(content: string): string {
  return content.startsWith("\uFEFF") ? content.slice(1) : content;
}

function parseYaml(content: string): unknown[] {
  try {
    return (
      parseAllDocuments(content)
        // A separator with nothing after it yields an untagged empty plain scalar, not null. Quoted
        // or tagged empty values, an explicit `null` or `~`, and broken documents are all validated.
        .filter(
          ({ contents, errors }) =>
            errors.length > 0 ||
            (contents !== null &&
              !(
                isScalar(contents) &&
                contents.type === "PLAIN" &&
                contents.source === "" &&
                contents.tag === undefined &&
                contents.anchor === undefined
              )),
        )
        .map((document) => {
          if (document.errors.length > 0) {
            throw document.errors[0];
          }
          return document.toJS();
        })
    );
  } catch {
    throw new PublicCliError("resource-yaml-invalid");
  }
}

/** Replacing malformed bytes would validate content that differs from the file. */
function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new PublicCliError("resource-encoding-invalid");
  }
}

async function readResourceFile(path: string): Promise<unknown[]> {
  const bytes = await readFile(path).catch(() => {
    throw new PublicCliError("resource-read-failed");
  });
  const extension = extname(path).toLowerCase();

  switch (extension) {
    case ".json":
      return [parseJson(decodeUtf8(bytes))];
    case ".jsonl":
      return parseJsonl(decodeUtf8(bytes));
    case ".yaml":
    case ".yml":
      return parseYaml(decodeUtf8(bytes));
    default:
      throw new PublicCliError("resource-format-unsupported");
  }
}

const RESOURCE_EXTENSIONS = new Set([".json", ".jsonl", ".yaml", ".yml"]);

/** Files read at once, so a large tree stays below the open-file limit. */
const FILE_READ_CONCURRENCY = 32;

/** A parsed resource and the target-relative file it was read from. */
export interface LoadedResource {
  file: string;
  resource: unknown;
}

async function readLocatedResourceFile(path: string, file: string): Promise<LoadedResource[]> {
  return (await readResourceFile(path)).map((resource) => ({ file, resource }));
}

/** A resource file in a directory tree that could not be read or parsed. */
export interface UnreadableResourceFile {
  file: string;
  error: unknown;
}

export interface LoadedResourceTree {
  resources: LoadedResource[];
  unreadable: UnreadableResourceFile[];
  /** Symbolic links found in a directory tree. They are never followed. */
  skippedSymlinks: string[];
}

interface DirectoryEntry {
  /** The name, or a label with escaped bytes when the name is not UTF-8. */
  name: string;
  /** Whether `name` leads back to this entry. */
  addressable: boolean;
  type: Pick<Dirent<Buffer>, "isDirectory" | "isFile" | "isSymbolicLink">;
}

async function readDirectoryEntries(path: string): Promise<DirectoryEntry[]> {
  const entries = await readdir(path, { withFileTypes: true, encoding: "buffer" }).catch(() => {
    throw new PublicCliError("resource-read-failed");
  });
  return entries.map((type) => {
    const name = type.name.toString("utf-8");
    if (Buffer.from(name).equals(type.name)) return { name, addressable: true, type };
    // Show the bytes, and escape `<` too, so that two such names never share a label.
    const label = type.name
      .toString("latin1")
      .replace(/[<\u0080-\u00ff]/g, (byte) => `<${byte.charCodeAt(0).toString(16).toUpperCase()}>`);
    return { name: label, addressable: false, type };
  });
}

/**
 * A `topik compile` output tree holds compilation descriptors (`materialization.json`,
 * `semantic.json`) beside its `resources/` envelopes; only the envelopes are resources.
 */
function isCompilationOutputTree(entries: readonly DirectoryEntry[]): boolean {
  const names = new Map(entries.map((entry) => [entry.name, entry.type]));
  return (
    names.get("materialization.json")?.isFile() === true &&
    names.get("semantic.json")?.isFile() === true &&
    names.get("resources")?.isDirectory() === true
  );
}

interface CollectedEntries {
  files: string[];
  symlinks: string[];
  /** Resource files and directories whose names are not UTF-8, so that no path reaches them. */
  misnamed: string[];
}

/** Collect resource files and links below `root`, skipping `node_modules` and dot-directories. */
async function collectResourceFiles(
  root: string,
  relativeDir: string,
  entries: readonly DirectoryEntry[],
  found: CollectedEntries,
): Promise<void> {
  for (const { name, addressable, type } of entries) {
    const relativePath = relativeDir.length === 0 ? name : `${relativeDir}/${name}`;
    const isResourceName = RESOURCE_EXTENSIONS.has(extname(name).toLowerCase());
    const isSkippedDirectoryName = name === "node_modules" || name.startsWith(".");
    if (type.isDirectory()) {
      if (isSkippedDirectoryName) continue;
      if (!addressable) {
        found.misnamed.push(relativePath);
        continue;
      }
      const children = await readDirectoryEntries(join(root, relativePath));
      await collectResourceFiles(root, relativePath, children, found);
      continue;
    }
    if (type.isFile() && isResourceName)
      (addressable ? found.files : found.misnamed).push(relativePath);
    // Any other link may lead to a directory of resources; only following it would tell.
    if (type.isSymbolicLink() && (isResourceName || !isSkippedDirectoryName))
      found.symlinks.push(relativePath);
  }
}

/**
 * Load resources from a file, a directory tree, or a `topik compile` output directory.
 * A single file target fails on its own error; in a directory, each file that cannot
 * be read or parsed is recorded and the remaining files are still loaded.
 */
export async function loadLocatedResources(path: string): Promise<LoadedResourceTree> {
  const info = await stat(path).catch(() => {
    throw new PublicCliError("resource-access-failed");
  });

  if (info.isFile()) {
    return {
      resources: await readLocatedResourceFile(path, basename(path)),
      unreadable: [],
      skippedSymlinks: [],
    };
  }

  const rootEntries = await readDirectoryEntries(path);
  const found: CollectedEntries = { files: [], symlinks: [], misnamed: [] };
  if (isCompilationOutputTree(rootEntries)) {
    const resourceEntries = await readDirectoryEntries(join(path, "resources"));
    await collectResourceFiles(path, "resources", resourceEntries, found);
  } else {
    await collectResourceFiles(path, "", rootEntries, found);
  }
  const { files, symlinks: skippedSymlinks, misnamed } = found;
  files.sort(compareBytes);
  skippedSymlinks.sort(compareBytes);

  const results: ({ resources: LoadedResource[] } | { unreadable: UnreadableResourceFile })[] = [];
  const pending = files.entries();
  const readPending = async (): Promise<void> => {
    for (const [index, file] of pending) {
      results[index] = await readLocatedResourceFile(join(path, ...file.split("/")), file).then(
        (resources) => ({ resources }),
        (error: unknown) => ({ unreadable: { file, error } }),
      );
    }
  };
  await Promise.all(Array.from({ length: FILE_READ_CONCURRENCY }, readPending));
  return {
    resources: results.flatMap((result) => ("resources" in result ? result.resources : [])),
    unreadable: [
      ...results.flatMap((result) => ("unreadable" in result ? [result.unreadable] : [])),
      ...misnamed.map((file) => ({ file, error: new PublicCliError("resource-name-invalid") })),
    ].sort((left, right) => compareBytes(left.file, right.file)),
    skippedSymlinks,
  };
}

function compareBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

/** Print the `--json` report as one JSON document on stdout. */
function printReport(report: Omit<ValidationReportJson, "version" | "valid">): void {
  const result: ValidationReportJson = {
    version: 1,
    valid: report.diagnostics.length === 0,
    resources: report.resources,
    checks: report.checks,
    diagnostics: report.diagnostics,
    skippedSymlinks: report.skippedSymlinks,
  };
  console.log(JSON.stringify(result, null, 2));
}

export const validate = command({
  name: "validate",
  desc: "Validate Topik resource files in JSON, JSONL, or YAML format against schemas",
  options: {
    path: positional("path")
      .desc("Resource file, directory, or compilation output to validate")
      .required(),
    graph: boolean("graph")
      .desc(
        "Also check the resources as one complete set: unique type/name and resolvable references",
      )
      .default(false),
    content: boolean("content")
      .desc("Also check the Topik content of CoursePage, Guide, and WikiPage resources")
      .default(false),
    json: boolean("json").desc("Print machine-readable results on stdout").default(false),
  },
  handler: async (options) => {
    const target = resolve(options.path);
    const checks: ValidationCheck[] = ["schema"];
    if (options.graph === true) checks.push("graph");
    if (options.content === true) checks.push("content");
    const json = options.json === true;

    let tree: LoadedResourceTree;
    try {
      tree = await loadLocatedResources(target);
    } catch (error) {
      if (json)
        printReport({
          resources: 0,
          checks,
          diagnostics: [toReadDiagnosticJson(undefined, error)],
          skippedSymlinks: [],
        });
      throw error;
    }
    const { resources: loaded, unreadable, skippedSymlinks } = tree;
    // A gate pointed at the wrong directory must not pass because it checked nothing.
    const noneFound =
      loaded.length === 0 && unreadable.length === 0
        ? new PublicCliError("resource-none-found")
        : undefined;

    const located: {
      index: number;
      check: Exclude<ValidationCheck, "read">;
      error: LocatedValidationError;
    }[] = [];
    loaded.forEach(({ file, resource }, index) => {
      for (const error of validateResources([resource]).errors)
        located.push({ index, check: "schema", error: { ...error, file } });
      if (options.content === true)
        for (const error of validateResourceContent([resource]).errors)
          located.push({ index, check: "content", error: { ...error, file } });
    });
    if (options.graph === true) {
      for (const { index, ...error } of validateResourceGraph(loaded.map((item) => item.resource))
        .errors)
        located.push({ index, check: "graph", error: { ...error, file: loaded[index]?.file } });
    }
    // Stable: each resource's schema, content, then graph errors, in file order.
    located.sort((left, right) => left.index - right.index);
    const errors = located.map((item) => item.error);

    if (json) {
      printReport({
        resources: loaded.length,
        checks,
        diagnostics: [
          ...(noneFound === undefined ? [] : [toReadDiagnosticJson(undefined, noneFound)]),
          ...unreadable.map(({ file, error }) => toReadDiagnosticJson(file, error)),
          ...located.map(({ check, error }) => toValidationDiagnosticJson(error, check)),
        ],
        skippedSymlinks: skippedSymlinks.map(safeFileLabel),
      });
      if (noneFound !== undefined) throw noneFound;
      if (errors.length > 0 || unreadable.length > 0)
        throw new PublicCliError("resource-validation-failed");
      return;
    }

    for (const file of skippedSymlinks) {
      console.error(formatSkippedSymlink(file));
    }
    if (noneFound !== undefined) throw noneFound;

    for (const { file, error } of unreadable) {
      console.error(formatUnreadableResourceFile(file, error));
    }

    if (errors.length === 0 && unreadable.length === 0) {
      console.log(`Validated ${loaded.length} resources`);
      return;
    }
    if (errors.length > 0) {
      console.error(formatValidationFailure(errors, loaded.length, "validating resources"));
    }
    if (unreadable.length > 0) {
      console.error(
        `${unreadable.length} resource file(s) could not be read or parsed; ` +
          `${loaded.length} resources were validated`,
      );
    }
    throw new PublicCliError("resource-validation-failed");
  },
});
