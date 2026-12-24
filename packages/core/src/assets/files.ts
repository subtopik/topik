import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TOPIK_ASSET_LIMITS, TOPIK_PATH_VERSION } from "./constants";
import {
  topikAssetDiagnostic,
  type TopikAssetDiagnostic,
  type TopikAssetResult,
} from "./diagnostics";
import { validateTopikPath, validateTopikPathSet } from "./path";

export type PortableAssetFileType =
  | "regular"
  | "symlink"
  | "hardlink"
  | "gitlink"
  | "device"
  | "fifo"
  | "socket"
  | "special"
  | "sparse"
  | "archive-link";

export interface PortableAssetFileDescriptor {
  path: string;
  type: PortableAssetFileType;
  source?: "git" | "archive" | "filesystem";
  /** Git mode (`100644`) or archive mode (`0644`). */
  mode: string;
  bytes?: Uint8Array;
  linkCount?: number;
  hasAlternateDataStream?: boolean;
  contentFilter?: string;
  workingTreeEncoding?: string;
}

/**
 * @internal Stable category of a refused portable read. Compiler errors expose it as a
 * sanitized reason; diagnostic wording stays a non-contractual debugging aid.
 */
export type PortableReadFailureReason =
  | "symbolic-link"
  | "hard-linked"
  | "executable"
  | "special-file"
  | "too-large"
  | "git-lfs-pointer"
  | "git-filtered"
  | "git-submodule"
  | "platform-unsupported"
  | "changed-during-read";

interface PortableReadFailure {
  message: string;
  reason?: PortableReadFailureReason;
}

const failureReasons = new WeakMap<TopikAssetDiagnostic, PortableReadFailureReason>();

/** @internal First stable failure category attached by the portable reader, if any. */
export function portableReadFailureReason(
  diagnostics: readonly TopikAssetDiagnostic[],
): PortableReadFailureReason | undefined {
  for (const diagnostic of diagnostics) {
    const reason = failureReasons.get(diagnostic);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

export function validatePortableAssetFile(
  file: PortableAssetFileDescriptor,
): TopikAssetResult<PortableAssetFileDescriptor> {
  const diagnostics: TopikAssetDiagnostic[] = [];
  const path = validateTopikPath(file.path);
  if (!path.ok) diagnostics.push(...path.diagnostics);
  const basename = file.path.split("/").at(-1)?.toLowerCase();
  if ([".gitattributes", ".gitmodules", ".lfsconfig"].includes(basename ?? "")) {
    diagnostics.push(
      unsupported(file, "Security-sensitive Git configuration cannot be asset-owned"),
    );
  }
  if (
    file.type !== "regular" ||
    !hasPortableMode(file) ||
    (file.source !== "git" && file.linkCount !== 1) ||
    file.hasAlternateDataStream === true ||
    (file.contentFilter !== undefined && !isIneffectiveGitAttribute(file.contentFilter)) ||
    file.workingTreeEncoding !== undefined
  ) {
    diagnostics.push(
      unsupported(file, "Portable assets must be unfiltered regular non-executable files"),
    );
  }
  if (file.bytes === undefined) {
    diagnostics.push(
      topikAssetDiagnostic("TOPIK_ASSET_FILE_MISSING", "File bytes are unavailable", {
        descriptorVersion: TOPIK_PATH_VERSION,
        location: { path: file.path },
        recovery: "restore-file",
      }),
    );
  } else if (file.bytes.byteLength > TOPIK_ASSET_LIMITS.maxAssetBytes) {
    diagnostics.push(unsupported(file, "Asset bytes exceed the portable size limit", "too-large"));
  } else if (looksLikeGitLfsPointer(file.bytes)) {
    diagnostics.push(
      unsupported(
        file,
        "Git LFS pointers and near-miss signatures are not portable bytes",
        "git-lfs-pointer",
      ),
    );
  }
  return diagnostics.length === 0
    ? { ok: true, value: file, diagnostics: [] }
    : { ok: false, value: file, diagnostics };
}

export function validatePortableAssetTree(
  files: readonly PortableAssetFileDescriptor[],
): TopikAssetResult<readonly PortableAssetFileDescriptor[]> {
  const diagnostics: TopikAssetDiagnostic[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file.path)) {
      diagnostics.push(
        topikAssetDiagnostic("TOPIK_ASSET_PATH_COLLISION", "Tree repeats an exact file path", {
          descriptorVersion: TOPIK_PATH_VERSION,
          location: { path: file.path },
          reason: "casefold_collision",
        }),
      );
      continue;
    }
    seen.add(file.path);
    const validation = validatePortableAssetFile(file);
    if (!validation.ok) diagnostics.push(...validation.diagnostics);
  }
  const paths = validateTopikPathSet(files.map((file) => file.path));
  if (!paths.ok) diagnostics.push(...paths.diagnostics);
  return diagnostics.length === 0
    ? { ok: true, value: files, diagnostics: [] }
    : { ok: false, value: files, diagnostics };
}

/**
 * How project files are read on platforms without descriptor-anchored traversal (every
 * platform except Linux). Linux always uses anchored reads, whatever this says.
 *
 * - `"portable"`: lexical and resolved containment checks, no symbolic links at or below the
 *   root, and identity verification of the opened handle before and after the read. This
 *   does not contain reads against another process concurrently mutating the source tree.
 * - `"anchored"`: refuse to read (`platform-unsupported`) unless anchored traversal exists.
 */
export type FileSafety = "anchored" | "portable";

/**
 * Default {@link FileSafety}. Change this one constant to `"anchored"` to make portable
 * reads opt-in; the CLI flag and its help text derive their default from it.
 */
export const DEFAULT_FILE_SAFETY: FileSafety = "portable";

export interface ReadPortableAssetFileOptions {
  root: string;
  path: string;
  /** Optional tighter read limit; cannot exceed the portable asset maximum. */
  maxBytes?: number;
  /**
   * Whether a platform without anchored traversal may read by path. Defaults to
   * {@link DEFAULT_FILE_SAFETY}; ignored on Linux.
   */
  fileSafety?: FileSafety;
}

/** @internal True when no project file can be read on this platform under `fileSafety`. */
export function refusesProjectFileReads(fileSafety: FileSafety = DEFAULT_FILE_SAFETY): boolean {
  return !hasAnchoredTraversal() && !usesPortableFileReads(fileSafety);
}

/** True when reads on this platform use the weaker by-path mode under `fileSafety`. */
export function usesPortableFileReads(fileSafety: FileSafety = DEFAULT_FILE_SAFETY): boolean {
  return process.platform !== "linux" && fileSafety === "portable";
}

/** @internal State shared by the reads of one compilation. */
export interface PortableReadSession {
  /** `.gitattributes` rules above each root, by canonical root and root identity. */
  readonly ancestors: Map<string, Promise<readonly AncestorAttributes[]>>;
  /**
   * Completed and in-flight file reads of this session, so one compilation reads each file
   * once (a download link is proved by the link check and then compiled as an Asset) and
   * every stage sees the same bytes.
   */
  readonly reads: Map<string, Promise<TopikAssetResult<PortableAssetFileDescriptor>>>;
  readonly fileSafety: FileSafety;
}

/** @internal */
export function createPortableReadSession(
  fileSafety: FileSafety = DEFAULT_FILE_SAFETY,
): PortableReadSession {
  return { ancestors: new Map(), reads: new Map(), fileSafety };
}

export type PortableNavigationPathKind = "directory" | "missing" | "other";

/** @internal Classify directory navigation through anchored no-follow handles. */
export async function classifyPortableNavigationPath(
  options: ReadPortableAssetFileOptions,
): Promise<PortableNavigationPathKind> {
  const pathValidation = validateTopikPath(options.path);
  if (!pathValidation.ok) return "other";
  if (!hasAnchoredTraversal()) {
    if (usesPortableFileReads(options.fileSafety)) {
      return classifyPortableNavigationPathByPath(options.root, pathValidation.value.path);
    }
    // Without anchored traversal only absence is reported; it is what link resolution needs
    // to treat a nonexistent file as a page route rather than as an unreadable download.
    return (await isPortablePathMissing(options)) ? "missing" : "other";
  }

  const handles: FileHandle[] = [];
  try {
    const expectedRoot = await lstat(options.root, { bigint: true });
    if (!expectedRoot.isDirectory() || expectedRoot.isSymbolicLink()) return "other";
    const root = await open(
      options.root,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    handles.push(root);
    const openedRoot = await root.stat({ bigint: true });
    if (
      !openedRoot.isDirectory() ||
      expectedRoot.dev !== openedRoot.dev ||
      expectedRoot.ino !== openedRoot.ino
    ) {
      return "other";
    }

    for (const component of pathValidation.value.path.split("/")) {
      const parent = handles.at(-1);
      if (parent === undefined) return "other";
      const child = await open(
        procFdChild(parent.fd, component),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      handles.push(child);
      if (!(await child.stat({ bigint: true })).isDirectory()) return "other";
    }
    return "directory";
  } catch (error) {
    return isMissingFilesystemError(error) ? "missing" : "other";
  } finally {
    for (const handle of handles.reverse()) await handle.close().catch(() => undefined);
  }
}

/** Portable classification: every component must be a real directory, never a link. */
async function classifyPortableNavigationPathByPath(
  root: string,
  path: string,
): Promise<PortableNavigationPathKind> {
  try {
    let current = resolve(root);
    const rootStat = await lstat(current);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return "other";
    for (const component of path.split("/")) {
      current = join(current, component);
      const entry = await lstat(current);
      if (entry.isSymbolicLink() || !entry.isDirectory()) return "other";
    }
    return "directory";
  } catch (error) {
    return isMissingFilesystemError(error) ? "missing" : "other";
  }
}

function isMissingFilesystemError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function hasAnchoredTraversal(): boolean {
  return (
    process.platform === "linux" &&
    typeof constants.O_NOFOLLOW === "number" &&
    typeof constants.O_DIRECTORY === "number"
  );
}

async function isPortablePathMissing(options: ReadPortableAssetFileOptions): Promise<boolean> {
  try {
    await lstat(resolve(options.root, ...options.path.split("/")));
    return false;
  } catch (error) {
    return isMissingFilesystemError(error);
  }
}

/** Filesystem reader using no-follow traversal and stable same-handle identity checks. */
export async function readPortableAssetFile(
  options: ReadPortableAssetFileOptions,
): Promise<TopikAssetResult<PortableAssetFileDescriptor>> {
  return readPortableAssetFileAnchored(options, createPortableReadSession(options.fileSafety));
}

/** @internal Read each file once across one compilation. */
export async function readPortableAssetFileInSession(
  session: PortableReadSession,
  options: ReadPortableAssetFileOptions,
): Promise<TopikAssetResult<PortableAssetFileDescriptor>> {
  // Key on the canonical root, so a retargeted symlinked ancestor is a new read, and on every
  // option that changes the result.
  const root = await realpath(options.root).catch(() => resolve(options.root));
  const key = [root, options.path, options.maxBytes ?? "", options.fileSafety ?? ""].join("\0");
  let read = session.reads.get(key);
  if (read === undefined) {
    read = readPortableAssetFileAnchored(options, session);
    session.reads.set(key, read);
    // A file that changed while it was read may read cleanly a moment later: retry next time.
    void read.then(
      (result) => {
        if (
          !result.ok &&
          portableReadFailureReason(result.diagnostics) === "changed-during-read" &&
          session.reads.get(key) === read
        )
          session.reads.delete(key);
      },
      // The caller receives the rejection; a read that threw is not cached either.
      () => {
        if (session.reads.get(key) === read) session.reads.delete(key);
      },
    );
  }
  return read;
}

/** @internal Deterministic race seam; not re-exported from the package root. */
export async function readPortableAssetFileWithTraversalHookForTest(
  options: ReadPortableAssetFileOptions,
  afterDirectoryOpened: (components: readonly string[]) => void | Promise<void>,
): Promise<TopikAssetResult<PortableAssetFileDescriptor>> {
  return readPortableAssetFileAnchored(options, createPortableReadSession(), afterDirectoryOpened);
}

/** @internal Deterministic same-handle race seam; not re-exported from the package root. */
export async function readPortableAssetFileWithReadHookForTest(
  options: ReadPortableAssetFileOptions,
  afterFileRead: () => void | Promise<void>,
  session: PortableReadSession = createPortableReadSession(),
): Promise<TopikAssetResult<PortableAssetFileDescriptor>> {
  return readPortableAssetFileAnchored(options, session, undefined, afterFileRead);
}

async function readPortableAssetFileAnchored(
  options: ReadPortableAssetFileOptions,
  session: PortableReadSession,
  afterDirectoryOpened?: (components: readonly string[]) => void | Promise<void>,
  afterFileRead?: () => void | Promise<void>,
): Promise<TopikAssetResult<PortableAssetFileDescriptor>> {
  const pathValidation = validateTopikPath(options.path);
  if (!pathValidation.ok) return { ok: false, diagnostics: pathValidation.diagnostics };
  const maxBytes = options.maxBytes ?? TOPIK_ASSET_LIMITS.maxAssetBytes;
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > TOPIK_ASSET_LIMITS.maxAssetBytes
  ) {
    return { ok: false, diagnostics: [unsupportedPath(options.path, "Invalid file read limit")] };
  }

  if (!hasAnchoredTraversal()) {
    // Linux without anchored traversal still fails closed below; only other platforms may
    // fall back to by-path reads, and only when the caller permits it.
    if (usesPortableFileReads(options.fileSafety ?? session.fileSafety)) {
      return readPortableAssetFileByPath(
        options,
        session,
        maxBytes,
        afterDirectoryOpened,
        afterFileRead,
      );
    }
    // Refuse before looking for the file: a missing file must not hide that no read can
    // ever succeed here (portable reads report missing files themselves).
    return {
      ok: false,
      diagnostics: [
        unsupportedPath(
          options.path,
          "This platform cannot prove descriptor-anchored no-follow traversal",
          "platform-unsupported",
        ),
      ],
    };
  }

  const fail = (failure: PortableReadFailure): TopikAssetResult<PortableAssetFileDescriptor> => ({
    ok: false,
    diagnostics: [unsupportedPath(options.path, failure.message, failure.reason)],
  });
  const directoryHandles: FileHandle[] = [];
  const gitBoundaryFingerprints: string[] = [];
  let fileHandle: FileHandle | undefined;
  try {
    const evidence = await sourceRootEvidence(session, options.root);
    const expectedRoot = await lstat(options.root, { bigint: true });
    if (!expectedRoot.isDirectory() || expectedRoot.isSymbolicLink()) {
      return fail({
        message: "Resource root is not a stable directory",
        reason: expectedRoot.isSymbolicLink() ? "symbolic-link" : "special-file",
      });
    }

    const rootHandle = await open(
      options.root,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    directoryHandles.push(rootHandle);
    const openedRoot = await rootHandle.stat({ bigint: true });
    if (
      !openedRoot.isDirectory() ||
      expectedRoot.dev !== openedRoot.dev ||
      expectedRoot.ino !== openedRoot.ino
    ) {
      return fail({
        message: "Resource root identity changed before open",
        reason: "changed-during-read",
      });
    }
    // The opened directory must be the one the ancestor attributes were collected for.
    if (`${openedRoot.dev}:${openedRoot.ino}` !== evidence.rootIdentity) {
      return fail({
        message: "Resource root changed after its Git attributes were collected",
        reason: "changed-during-read",
      });
    }
    const rootGitBoundary = await anchoredGitBoundaryFingerprint(rootHandle);
    if (!rootGitBoundary.ok) return fail(rootGitBoundary.failure);
    gitBoundaryFingerprints.push(rootGitBoundary.fingerprint);

    const components = options.path.split("/");
    const attributes: EffectiveGitAttributes = { macros: new Set() };
    const ancestorFailure = applyAncestorAttributes(evidence.ancestors, options.path, attributes);
    if (ancestorFailure !== undefined) return fail(ancestorFailure);
    const rootAttributeFailure = await applyGitAttributes(
      () => openAnchoredAttributes(rootHandle),
      options.path,
      attributes,
      evidence.ancestors.length === 0,
    );
    if (rootAttributeFailure !== undefined) return fail(rootAttributeFailure);
    for (let index = 0; index < components.length - 1; index++) {
      const parent = directoryHandles.at(-1);
      if (parent === undefined) throw new Error("Missing anchored parent directory handle");
      const child = await open(
        procFdChild(parent.fd, components[index]),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      directoryHandles.push(child);
      const stat = await child.stat({ bigint: true });
      if (!stat.isDirectory()) {
        return fail({ message: "Non-directory traversal is unsupported", reason: "special-file" });
      }
      const gitBoundary = await anchoredGitBoundaryFingerprint(child);
      if (!gitBoundary.ok) return fail(gitBoundary.failure);
      if (gitBoundary.present) {
        return fail({
          message: "Nested Git worktree or submodule traversal is unsupported",
          reason: "git-submodule",
        });
      }
      gitBoundaryFingerprints.push(gitBoundary.fingerprint);
      const attributeFailure = await applyGitAttributes(
        () => openAnchoredAttributes(child),
        components.slice(index + 1).join("/"),
        attributes,
        false,
      );
      if (attributeFailure !== undefined) return fail(attributeFailure);
      await afterDirectoryOpened?.(components.slice(0, index + 1));
    }

    const filtered = filteredAttributesFailure(attributes);
    if (filtered) return fail(filtered);

    const parent = directoryHandles.at(-1);
    if (parent === undefined) throw new Error("Missing anchored parent directory handle");
    fileHandle = await open(
      procFdChild(parent.fd, components.at(-1) ?? ""),
      constants.O_RDONLY |
        constants.O_NOFOLLOW |
        (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0),
    );
    const before = await fileHandle.stat({ bigint: true });
    const unsafeFile = unsafeFilesystemFileReason(before, maxBytes);
    if (unsafeFile !== undefined) return fail(unsafeFile);
    const bytes = await readInspectedFile(fileHandle, before.size);
    await afterFileRead?.();
    const after = await fileHandle.stat({ bigint: true });
    if (!hasStableFileIdentity(before, after)) {
      return fail({
        message: "File identity changed while hashing",
        reason: "changed-during-read",
      });
    }
    for (let index = 0; index < directoryHandles.length; index++) {
      const gitBoundary = await anchoredGitBoundaryFingerprint(directoryHandles[index]);
      if (!gitBoundary.ok) return fail(gitBoundary.failure);
      if (
        gitBoundary.fingerprint !== gitBoundaryFingerprints[index] ||
        (index > 0 && gitBoundary.present)
      ) {
        return fail({
          message: "Git worktree boundary evidence changed while the file was read",
          reason: "changed-during-read",
        });
      }
    }
    return validatePortableAssetFile({
      path: options.path,
      type: "regular",
      source: "filesystem",
      mode: "100644",
      bytes,
      linkCount: Number(after.nlink),
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      diagnostics: [
        code === "ENOENT"
          ? missingFile(options.path)
          : code === "ELOOP"
            ? unsupportedPath(options.path, SYMBOLIC_LINK_MESSAGE, "symbolic-link")
            : unsupportedPath(options.path, "File read failed without a portable no-follow proof"),
      ],
    };
  } finally {
    await fileHandle?.close().catch(() => undefined);
    await Promise.all(directoryHandles.map((handle) => handle.close().catch(() => undefined)));
  }
}

const PORTABLE_READ_FLAGS =
  constants.O_RDONLY |
  (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
  (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);

/**
 * Portable reader for platforms without descriptor-anchored traversal, mirroring the Markdown
 * reader's portable mode: every component at and below the root is inspected without
 * following links, the opened handle must be the inspected file, the resolved path must equal
 * the lexical one, and the whole path is inspected again after the read. These are pathname
 * checks; they do not contain a read against another process concurrently swapping
 * components between the checks. Git attribute handling is the anchored one.
 */
async function readPortableAssetFileByPath(
  options: ReadPortableAssetFileOptions,
  session: PortableReadSession,
  maxBytes: number,
  afterDirectoryInspected?: (components: readonly string[]) => void | Promise<void>,
  afterFileRead?: () => void | Promise<void>,
): Promise<TopikAssetResult<PortableAssetFileDescriptor>> {
  const fail = (failure: PortableReadFailure): TopikAssetResult<PortableAssetFileDescriptor> => ({
    ok: false,
    diagnostics: [unsupportedPath(options.path, failure.message, failure.reason)],
  });
  const changed = (message: string) => fail({ message, reason: "changed-during-read" });
  let fileHandle: FileHandle | undefined;
  try {
    const evidence = await sourceRootEvidence(session, options.root);
    const root = resolve(options.root);
    const rootStat = await lstat(root, { bigint: true });
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return fail({
        message: "Resource root is not a stable directory",
        reason: rootStat.isSymbolicLink() ? "symbolic-link" : "special-file",
      });
    }
    if (`${rootStat.dev}:${rootStat.ino}` !== evidence.rootIdentity) {
      return changed("Resource root changed after its Git attributes were collected");
    }

    const components = options.path.split("/");
    const directories: { path: string; stats: BigIntStats }[] = [{ path: root, stats: rootStat }];
    const gitBoundaryFingerprints: string[] = [];
    const rootGitBoundary = await portableGitBoundaryFingerprint(root);
    if (!rootGitBoundary.ok) return fail(rootGitBoundary.failure);
    gitBoundaryFingerprints.push(rootGitBoundary.fingerprint);
    const attributes: EffectiveGitAttributes = { macros: new Set() };
    const ancestorFailure = applyAncestorAttributes(evidence.ancestors, options.path, attributes);
    if (ancestorFailure !== undefined) return fail(ancestorFailure);
    const rootAttributeFailure = await applyGitAttributes(
      () => openPortableEntry(join(root, ".gitattributes")),
      options.path,
      attributes,
      evidence.ancestors.length === 0,
    );
    if (rootAttributeFailure !== undefined) return fail(rootAttributeFailure);
    let current = root;
    for (let index = 0; index < components.length - 1; index++) {
      current = join(current, components[index]);
      const stats = await lstat(current, { bigint: true });
      if (stats.isSymbolicLink()) {
        return fail({
          message: SYMBOLIC_LINK_MESSAGE,
          reason: "symbolic-link",
        });
      }
      if (!stats.isDirectory()) {
        return fail({ message: "Non-directory traversal is unsupported", reason: "special-file" });
      }
      directories.push({ path: current, stats });
      const gitBoundary = await portableGitBoundaryFingerprint(current);
      if (!gitBoundary.ok) return fail(gitBoundary.failure);
      if (gitBoundary.present) {
        return fail({
          message: "Nested Git worktree or submodule traversal is unsupported",
          reason: "git-submodule",
        });
      }
      gitBoundaryFingerprints.push(gitBoundary.fingerprint);
      const directory = current;
      const attributeFailure = await applyGitAttributes(
        () => openPortableEntry(join(directory, ".gitattributes")),
        components.slice(index + 1).join("/"),
        attributes,
        false,
      );
      if (attributeFailure !== undefined) return fail(attributeFailure);
      await afterDirectoryInspected?.(components.slice(0, index + 1));
    }
    const filtered = filteredAttributesFailure(attributes);
    if (filtered) return fail(filtered);

    const filePath = join(current, components.at(-1) ?? "");
    const entry = await lstat(filePath, { bigint: true });
    if (entry.isSymbolicLink()) {
      return fail({
        message: SYMBOLIC_LINK_MESSAGE,
        reason: "symbolic-link",
      });
    }
    // Checked before opening so directories and special files cannot block the open.
    const unsafeEntry = unsafeFilesystemFileReason(entry, maxBytes, portableFileChecks());
    if (unsafeEntry !== undefined) return fail(unsafeEntry);
    fileHandle = await open(filePath, PORTABLE_READ_FLAGS);
    const before = await fileHandle.stat({ bigint: true });
    if (before.dev !== entry.dev || before.ino !== entry.ino) {
      return changed("File identity changed between inspection and open");
    }
    const unsafeFile = unsafeFilesystemFileReason(before, maxBytes, portableFileChecks());
    if (unsafeFile !== undefined) return fail(unsafeFile);
    // A link or junction anywhere in the authored path (including a case or alias spelling
    // the lexical checks missed) makes the resolved path differ from the lexical one.
    // Compare in NFC: HFS+ (and APFS for names created decomposed) returns the stored
    // decomposed spelling for an NFC-authored name. This cannot redirect a read: every
    // component the kernel resolved was already lstat-checked by its authored name and is
    // not a link, and the opened handle is that inspected entry.
    const [canonicalRoot, canonicalFile] = await Promise.all([realpath(root), realpath(filePath)]);
    if (canonicalFile.normalize("NFC") !== resolve(canonicalRoot, ...components).normalize("NFC")) {
      return fail({
        message: "File path resolves through a link below the resource root",
        reason: "symbolic-link",
      });
    }
    const bytes = await readInspectedFile(fileHandle, before.size);
    await afterFileRead?.();
    const after = await fileHandle.stat({ bigint: true });
    if (!hasStableFileIdentity(before, after))
      return changed("File identity changed while hashing");
    // The path must still name the handle that was read, through the same directories.
    const finalEntry = await lstat(filePath, { bigint: true });
    if (
      finalEntry.isSymbolicLink() ||
      finalEntry.dev !== after.dev ||
      finalEntry.ino !== after.ino
    ) {
      return changed("File path no longer names the file that was read");
    }
    for (let index = 0; index < directories.length; index++) {
      const directory = directories[index];
      const again = await lstat(directory.path, { bigint: true });
      if (
        again.isSymbolicLink() ||
        !again.isDirectory() ||
        again.dev !== directory.stats.dev ||
        again.ino !== directory.stats.ino
      ) {
        return changed("A directory on the file path changed while the file was read");
      }
      const gitBoundary = await portableGitBoundaryFingerprint(directory.path);
      if (!gitBoundary.ok) return fail(gitBoundary.failure);
      if (
        gitBoundary.fingerprint !== gitBoundaryFingerprints[index] ||
        (index > 0 && gitBoundary.present)
      ) {
        return changed("Git worktree boundary evidence changed while the file was read");
      }
    }
    return validatePortableAssetFile({
      path: options.path,
      type: "regular",
      source: "filesystem",
      mode: "100644",
      bytes,
      linkCount: Number(after.nlink),
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, diagnostics: [missingFile(options.path)] };
    // O_NOFOLLOW (where the platform has it) refuses a final link swapped in after lstat.
    if (code === "ELOOP") {
      return fail({
        message: SYMBOLIC_LINK_MESSAGE,
        reason: "symbolic-link",
      });
    }
    return fail({ message: "File read failed without a portable path proof" });
  } finally {
    await fileHandle?.close().catch(() => undefined);
  }
}

/** Open a regular entry by path, refusing links and verifying the handle is the inspected entry. */
async function openPortableEntry(path: string): Promise<FileHandle> {
  const entry = await lstat(path, { bigint: true });
  if (entry.isSymbolicLink()) {
    throw Object.assign(new Error("Entry is a symbolic link"), { code: "ELOOP" });
  }
  if (!entry.isFile()) {
    throw Object.assign(new Error("Entry is not a regular file"), { code: "EFTYPE" });
  }
  const handle = await open(path, PORTABLE_READ_FLAGS);
  const opened = await handle.stat({ bigint: true });
  if (opened.dev !== entry.dev || opened.ino !== entry.ino) {
    await handle.close().catch(() => undefined);
    throw Object.assign(new Error("Entry changed before it was opened"), { code: "ESTALE" });
  }
  return handle;
}

/** Portable counterpart of {@link anchoredGitBoundaryFingerprint}, inspected without following links. */
async function portableGitBoundaryFingerprint(
  directory: string,
): Promise<AnchoredGitBoundaryProof> {
  try {
    const entry = await lstat(join(directory, ".git"), { bigint: true });
    if (entry.isSymbolicLink()) {
      return {
        ok: false,
        failure: {
          message: "Git boundary could not be inspected without following links",
          reason: "symbolic-link",
        },
      };
    }
    if (!entry.isFile() && !entry.isDirectory()) {
      return {
        ok: false,
        failure: {
          message: "Git boundary is not a regular file or directory",
          reason: "special-file",
        },
      };
    }
    return { ok: true, present: true, fingerprint: gitBoundaryFingerprint(entry) };
  } catch (error) {
    return isMissingFilesystemError(error)
      ? { ok: true, present: false, fingerprint: "absent" }
      : {
          ok: false,
          failure: { message: "Git boundary could not be inspected without following links" },
        };
  }
}

function missingFile(path: string): TopikAssetDiagnostic {
  return topikAssetDiagnostic("TOPIK_ASSET_FILE_MISSING", "Asset file is missing", {
    location: { path },
    recovery: "restore-file",
  });
}

interface AncestorAttributes {
  /** Path of the root below this directory, with `/` separators. */
  prefix: string;
  lines: readonly string[];
}

interface SourceRootEvidence {
  /** `dev:ino` of the canonical root the ancestors belong to. */
  rootIdentity: string;
  /**
   * The directories above the root that Git reads `.gitattributes` from, starting at the top of
   * the repository. Empty when the root is itself the top or is in no repository.
   */
  ancestors: readonly AncestorAttributes[];
}

/**
 * A retargeted ancestor symlink changes which tree supplies the bytes, so the root is resolved
 * for every read and its ancestors are collected once per canonical root.
 */
async function sourceRootEvidence(
  session: PortableReadSession,
  root: string,
): Promise<SourceRootEvidence> {
  const { canonicalRoot, rootIdentity } = await canonicalRootIdentity(resolve(root));
  if (isIsolatedRoot(canonicalRoot)) return { rootIdentity, ancestors: [] };
  const key = `${canonicalRoot}\0${rootIdentity}`;
  let ancestors = session.ancestors.get(key);
  if (ancestors === undefined) {
    ancestors = collectAncestorAttributes(canonicalRoot);
    session.ancestors.set(key, ancestors);
  }
  return { rootIdentity, ancestors: await ancestors };
}

async function collectAncestorAttributes(canonicalRoot: string): Promise<AncestorAttributes[]> {
  const directories: string[] = [];
  for (let current = canonicalRoot; ; current = dirname(current)) {
    if (current !== canonicalRoot) directories.push(current);
    if (await isGitRepositoryEntry(join(current, ".git"))) break;
    if (dirname(current) === current) return [];
  }
  return Promise.all(
    directories.reverse().map(async (directory) => ({
      prefix: relative(directory, canonicalRoot).split(sep).join("/").normalize("NFC"),
      lines: await readAncestorAttributes(join(directory, ".gitattributes")),
    })),
  );
}

/**
 * Whether Git would take this `.git` entry for a repository. Git walks past a directory without
 * these three entries; a file names the repository of a linked worktree or submodule.
 */
async function isGitRepositoryEntry(path: string): Promise<boolean> {
  try {
    const entry = await stat(path);
    if (!entry.isDirectory()) return entry.isFile();
    const [head, objects, refs] = await Promise.all([
      lstat(join(path, "HEAD")),
      stat(join(path, "objects")),
      stat(join(path, "refs")),
    ]);
    return !head.isDirectory() && objects.isDirectory() && refs.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Rules of a `.gitattributes` above the root. It is not part of the project, so one that is
 * missing, a link, special, unreadable or oversized is skipped rather than failing every read;
 * Git also ignores links and unreadable files.
 */
async function readAncestorAttributes(path: string): Promise<string[]> {
  let handle: FileHandle | undefined;
  try {
    handle = await openPortableEntry(path);
    const { size } = await handle.stat({ bigint: true });
    if (size > GIT_ATTRIBUTES_MAX_BYTES) return [];
    return gitAttributeLines(new TextDecoder().decode(await readInspectedFile(handle, size)));
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** Far above any real `.gitattributes`; bounds what one read can allocate. */
const GIT_ATTRIBUTES_MAX_BYTES = 1024n * 1024n;

async function canonicalRootIdentity(
  root: string,
): Promise<{ canonicalRoot: string; rootIdentity: string }> {
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(root);
  } catch {
    canonicalRoot = root;
  }
  try {
    const stats = await stat(canonicalRoot, { bigint: true });
    return { canonicalRoot, rootIdentity: `${stats.dev}:${stats.ino}` };
  } catch (error) {
    return {
      canonicalRoot,
      rootIdentity: `error:${(error as NodeJS.ErrnoException).code ?? "unknown"}`,
    };
  }
}

/** Canonical roots of private scratch trees that no ancestor repository describes. */
const ISOLATED_ROOTS = new Set<string>();

function isIsolatedRoot(canonicalRoot: string): boolean {
  for (const root of ISOLATED_ROOTS) {
    // Canonical roots use the platform separator; Windows paths use `\`.
    const below = relative(root, canonicalRoot);
    if (below === "" || (below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below)))
      return true;
  }
  return false;
}

/**
 * @internal Read `root` as a tree outside any Git repository while `action` runs. For private
 * scratch directories written from a complete source snapshot: the snapshot is the evidence, so
 * the attributes of a repository above the temporary directory must not apply. Attribute
 * files inside the tree still do.
 */
export async function withIsolatedSourceRoot<T>(
  root: string,
  action: () => Promise<T>,
): Promise<T> {
  // As canonicalRootIdentity does, a root that cannot be resolved stands for itself.
  const canonical = await realpath(root).catch(() => resolve(root));
  ISOLATED_ROOTS.add(canonical);
  try {
    return await action();
  } finally {
    ISOLATED_ROOTS.delete(canonical);
  }
}

/**
 * How a `.git` entry is bound while a file is read, by both readers: a gitfile by its full
 * stats, a directory by identity alone, because Git's lock files change its timestamps.
 */
function gitBoundaryFingerprint(stats: BigIntStats): string {
  return `present:${stats.isDirectory() ? identityStamp(stats) : statStamp(stats)}`;
}

function identityStamp(stats: BigIntStats): string {
  return [stats.dev, stats.ino, stats.mode].join(":");
}

function statStamp(stats: BigIntStats): string {
  return [
    stats.dev,
    stats.ino,
    stats.mode,
    stats.nlink,
    stats.size,
    stats.ctimeNs,
    stats.mtimeNs,
  ].join(":");
}

type AnchoredGitBoundaryProof =
  | { ok: true; fingerprint: string; present: boolean }
  | { ok: false; failure: PortableReadFailure };

async function anchoredGitBoundaryFingerprint(
  directory: FileHandle,
): Promise<AnchoredGitBoundaryProof> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(
      procFdChild(directory.fd, ".git"),
      constants.O_RDONLY |
        constants.O_NOFOLLOW |
        (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0),
    );
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() && !before.isDirectory()) {
      return {
        ok: false,
        failure: {
          message: "Git boundary is not a regular file or directory",
          reason: "special-file",
        },
      };
    }
    const after = await handle.stat({ bigint: true });
    if (gitBoundaryFingerprint(before) !== gitBoundaryFingerprint(after)) {
      return {
        ok: false,
        failure: {
          message: "Git boundary identity changed while it was inspected",
          reason: "changed-during-read",
        },
      };
    }
    return {
      ok: true,
      present: true,
      fingerprint: gitBoundaryFingerprint(after),
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT"
      ? { ok: true, present: false, fingerprint: "absent" }
      : {
          ok: false,
          failure: {
            message: "Git boundary could not be inspected without following links",
            reason: code === "ELOOP" ? "symbolic-link" : undefined,
          },
        };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** Attributes that make Git store other bytes than the worktree holds. */
function filteredAttributesFailure(
  attributes: EffectiveGitAttributes,
): PortableReadFailure | undefined {
  return attributes.filter === "set" || attributes.workingTreeEncoding === "set"
    ? {
        message: "Effective Git content filters or working-tree encoding are not portable",
        reason: "git-filtered",
      }
    : undefined;
}

function isIneffectiveGitAttribute(value: string | undefined): boolean {
  return value === "unspecified" || value === "unset";
}

interface EffectiveGitAttributes {
  filter?: "set" | "unset" | "unspecified";
  workingTreeEncoding?: "set" | "unset" | "unspecified";
  /** Macro names whose expansion may set a content filter or working-tree encoding. */
  macros: Set<string>;
}

/** Rules of the directories above the root, from the top of the repository down. */
function applyAncestorAttributes(
  ancestors: readonly AncestorAttributes[],
  path: string,
  state: EffectiveGitAttributes,
): PortableReadFailure | undefined {
  for (const [index, { prefix, lines }] of ancestors.entries()) {
    const failure = applyGitAttributeLines(lines, `${prefix}/${path}`, state, index === 0);
    if (failure !== undefined) return failure;
  }
  return undefined;
}

/** Apply one `.gitattributes` file at or below the root; `relativePath` is relative to it. */
async function applyGitAttributes(
  openAttributes: () => Promise<FileHandle>,
  relativePath: string,
  state: EffectiveGitAttributes,
  top: boolean,
): Promise<PortableReadFailure | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await openAttributes();
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n) {
      return {
        message: "Git attribute evidence is not a stable regular file",
        reason: "git-filtered",
      };
    }
    if (before.size > GIT_ATTRIBUTES_MAX_BYTES) {
      return { message: "Git attribute evidence exceeds the size limit", reason: "git-filtered" };
    }
    const bytes = await readInspectedFile(handle, before.size);
    const after = await handle.stat({ bigint: true });
    if (!hasStableFileIdentity(before, after)) {
      return {
        message: "Git attribute evidence changed while it was evaluated",
        reason: "changed-during-read",
      };
    }
    let source: string;
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { message: "Git attribute evidence is not strict UTF-8", reason: "git-filtered" };
    }
    return applyGitAttributeLines(gitAttributeLines(source), relativePath, state, top);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT"
      ? undefined
      : {
          message: "Git attribute evidence could not be read without following links",
          reason: code === "ELOOP" ? "symbolic-link" : undefined,
        };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function gitAttributeLines(source: string): string[] {
  return source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

/**
 * Apply the rules of one `.gitattributes` file. A line matters only when it can affect `filter`
 * or `working-tree-encoding` and its pattern matches `relativePath`. Git accepts macro
 * definitions only in the file at the `top` of the repository.
 */
function applyGitAttributeLines(
  lines: readonly string[],
  relativePath: string,
  state: EffectiveGitAttributes,
  top: boolean,
): PortableReadFailure | undefined {
  // Git resolves macros after reading every definition, so collect filtering macros (and
  // macros that expand to them, in any order) before applying any rule.
  const definitions = top
    ? lines.flatMap((line) => {
        const parsed = splitGitAttributeLine(line);
        return parsed?.pattern.startsWith("[attr]") ? [parsed] : [];
      })
    : [];
  for (let changed = true; changed;) {
    changed = false;
    for (const definition of definitions) {
      const name = definition.pattern.slice("[attr]".length);
      if (
        !state.macros.has(name) &&
        definition.fields.some(
          (token) => isPortableAttributeToken(token) || state.macros.has(attributeTokenName(token)),
        )
      ) {
        state.macros.add(name);
        changed = true;
      }
    }
  }
  for (const line of lines) {
    const parsed = splitGitAttributeLine(line);
    if (parsed === undefined) {
      if (/(?:filter|working-tree-encoding)/u.test(line) || state.macros.size > 0) {
        return {
          message: "Quoted Git attribute patterns cannot be proven by the filesystem compiler",
          reason: "git-filtered",
        };
      }
      continue;
    }
    const { pattern, fields } = parsed;
    const relevant = fields.some(
      (token) => isPortableAttributeToken(token) || state.macros.has(attributeTokenName(token)),
    );
    // Git ignores negative patterns in attribute files.
    if (!relevant || pattern.startsWith("[attr]") || pattern.startsWith("!")) continue;
    if (!gitAttributePatternMatches(pattern, relativePath)) continue;
    for (const token of fields) {
      if (state.macros.has(attributeTokenName(token))) {
        return {
          message: "Git attribute macros cannot be proven by the filesystem compiler",
          reason: "git-filtered",
        };
      }
      applyAttributeToken(token, state);
    }
  }
  return undefined;
}

function openAnchoredAttributes(directory: FileHandle): Promise<FileHandle> {
  return open(
    procFdChild(directory.fd, ".gitattributes"),
    constants.O_RDONLY |
      constants.O_NOFOLLOW |
      (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0),
  );
}

/** Split a pattern from its attributes, decoding Git's C-style quoted patterns. */
function splitGitAttributeLine(line: string): { pattern: string; fields: string[] } | undefined {
  const fieldsOf = (rest: string) => rest.split(/[\t ]+/u).filter((field) => field.length > 0);
  if (!line.startsWith('"')) {
    const [pattern, ...fields] = line.split(/[\t ]+/u);
    return { pattern, fields };
  }
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 1; index < line.length; index++) {
    // Literal characters are whole code points, so supplementary-plane text stays intact.
    const character = String.fromCodePoint(line.codePointAt(index) ?? 0);
    if (character === '"') {
      const rest = line.slice(index + 1);
      if (rest.length > 0 && !/^[\t ]/u.test(rest)) return undefined;
      try {
        const pattern = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
        return { pattern, fields: fieldsOf(rest) };
      } catch {
        return undefined;
      }
    }
    if (character !== "\\") {
      bytes.push(...encoder.encode(character));
      index += character.length - 1;
      continue;
    }
    const next = line[++index];
    const simple: Record<string, number> = {
      '"': 0x22,
      "\\": 0x5c,
      a: 0x07,
      b: 0x08,
      f: 0x0c,
      n: 0x0a,
      r: 0x0d,
      t: 0x09,
      v: 0x0b,
    };
    if (next !== undefined && Object.hasOwn(simple, next)) {
      bytes.push(simple[next]);
    } else if (/^[0-3][0-7]{2}$/u.test(line.slice(index, index + 3))) {
      bytes.push(Number.parseInt(line.slice(index, index + 3), 8));
      index += 2;
    } else {
      return undefined;
    }
  }
  return undefined;
}

function attributeTokenName(token: string): string {
  return token.replace(/^[!-]/u, "").split("=", 1)[0];
}

function applyAttributeToken(token: string, state: EffectiveGitAttributes): void {
  const rawName = attributeTokenName(token);
  const property =
    rawName === "filter"
      ? "filter"
      : rawName === "working-tree-encoding"
        ? "workingTreeEncoding"
        : undefined;
  if (property === undefined) return;
  state[property] = token.startsWith("!") ? "unspecified" : token.startsWith("-") ? "unset" : "set";
}

function isPortableAttributeToken(token: string): boolean {
  return /^(?:[!-])?(?:filter|working-tree-encoding)(?:=|$)/u.test(token);
}

/**
 * Whether a Git attribute pattern matches `relativePath`, byte by byte as Git's `wildmatch`: a
 * pattern without a slash is compared with the file name, any other with the whole path.
 */
function gitAttributePatternMatches(pattern: string, relativePath: string): boolean {
  if (pattern.length === 0 || pattern.endsWith("/")) return false;
  const anchored = pattern.startsWith("/");
  const body = anchored ? pattern.slice(1) : pattern;
  const wholePath = anchored || body.includes("/");
  const candidate = wholePath ? relativePath : (relativePath.split("/").at(-1) ?? "");
  const encoder = new TextEncoder();
  const tokens = compileGlob(encoder.encode(body), wholePath);
  return tokens !== undefined && matchGlob(tokens, encoder.encode(candidate));
}

const byteOf = (character: string) => character.charCodeAt(0);
const SLASH = byteOf("/");
const STAR = byteOf("*");
const BACKSLASH = byteOf("\\");
const BRACKET_OPEN = byteOf("[");
const BRACKET_CLOSE = byteOf("]");

type GlobToken =
  | { kind: "byte"; value: number }
  /** One byte other than `/`; `set` limits which. */
  | { kind: "one"; set?: ReadonlySet<number>; negated?: boolean }
  /** Zero or more bytes; `slash` allows `/`. */
  | { kind: "star"; slash: boolean }
  /** Optional group: either skip the next `length` tokens or match them. */
  | { kind: "optional"; length: number };

/** Tokens of a pattern, or `undefined` for one that Git never matches. */
function compileGlob(pattern: Uint8Array, wholePath: boolean): GlobToken[] | undefined {
  const tokens: GlobToken[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const value = pattern[index];
    if (value === STAR) {
      let end = index;
      while (pattern[end] === STAR) end++;
      const component =
        end - index > 1 &&
        (index === 0 || pattern[index - 1] === SLASH) &&
        (end === pattern.length ||
          pattern[end] === SLASH ||
          (pattern[end] === BACKSLASH && pattern[end + 1] === SLASH));
      if (!component || !wholePath) {
        tokens.push({ kind: "star", slash: false });
      } else if (pattern[end] !== SLASH) {
        tokens.push({ kind: "star", slash: true });
      } else {
        // A double-asterisk component followed by `/` matches zero or more whole directories.
        tokens.push({ kind: "optional", length: 2 });
        tokens.push({ kind: "star", slash: true });
        tokens.push({ kind: "byte", value: SLASH });
        end++;
      }
      index = end - 1;
    } else if (value === byteOf("?")) {
      tokens.push({ kind: "one" });
    } else if (value === BRACKET_OPEN) {
      const bracket = parseBracketExpression(pattern, index);
      if (bracket === undefined) return undefined;
      tokens.push({ kind: "one", set: bracket.set, negated: bracket.negated });
      index = bracket.end;
    } else if (value === BACKSLASH) {
      if (++index >= pattern.length) return undefined;
      tokens.push({ kind: "byte", value: pattern[index] });
    } else {
      tokens.push({ kind: "byte", value });
    }
  }
  return tokens;
}

/** Inclusive byte ranges of each POSIX class in the C locale. */
const POSIX_CLASSES: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  alnum: [
    [0x30, 0x39],
    [0x41, 0x5a],
    [0x61, 0x7a],
  ],
  alpha: [
    [0x41, 0x5a],
    [0x61, 0x7a],
  ],
  blank: [
    [0x09, 0x09],
    [0x20, 0x20],
  ],
  cntrl: [
    [0x00, 0x1f],
    [0x7f, 0x7f],
  ],
  digit: [[0x30, 0x39]],
  graph: [[0x21, 0x7e]],
  lower: [[0x61, 0x7a]],
  print: [[0x20, 0x7e]],
  punct: [
    [0x21, 0x2f],
    [0x3a, 0x40],
    [0x5b, 0x60],
    [0x7b, 0x7e],
  ],
  // Git's own table leaves out vertical tab and form feed.
  space: [
    [0x09, 0x0a],
    [0x0d, 0x0d],
    [0x20, 0x20],
  ],
  upper: [[0x41, 0x5a]],
  xdigit: [
    [0x30, 0x39],
    [0x41, 0x46],
    [0x61, 0x66],
  ],
};

/** The bytes a bracket expression names; `undefined` when it is unterminated or malformed. */
function parseBracketExpression(
  pattern: Uint8Array,
  start: number,
): { set: Set<number>; negated: boolean; end: number } | undefined {
  const set = new Set<number>();
  let index = start + 1;
  const negated = pattern[index] === byteOf("!") || pattern[index] === byteOf("^");
  if (negated) index++;
  // The byte a following `-` ranges from; none after a range or a class.
  let previous: number | undefined;
  for (let first = true; first || pattern[index] !== BRACKET_CLOSE; first = false, index++) {
    if (index >= pattern.length) return undefined;
    let value = pattern[index];
    if (
      value === byteOf("-") &&
      previous !== undefined &&
      index + 1 < pattern.length &&
      pattern[index + 1] !== BRACKET_CLOSE
    ) {
      value = pattern[++index];
      if (value === BACKSLASH) {
        if (++index >= pattern.length) return undefined;
        value = pattern[index];
      }
      for (let member = previous; member <= value; member++) set.add(member);
      previous = undefined;
      continue;
    }
    if (value === BRACKET_OPEN && pattern[index + 1] === byteOf(":")) {
      const close = pattern.indexOf(BRACKET_CLOSE, index + 2);
      if (close === -1) return undefined;
      if (close > index + 2 && pattern[close - 1] === byteOf(":")) {
        const name = String.fromCharCode(...pattern.subarray(index + 2, close - 1));
        if (!Object.hasOwn(POSIX_CLASSES, name)) return undefined;
        for (const [from, to] of POSIX_CLASSES[name])
          for (let member = from; member <= to; member++) set.add(member);
        previous = undefined;
        index = close;
        continue;
      }
    }
    if (value === BACKSLASH) {
      if (++index >= pattern.length) return undefined;
      value = pattern[index];
    }
    set.add(value);
    previous = value;
  }
  return { set, negated, end: index };
}

/** Linear-time simulation of the token automaton: O(tokens * candidate bytes). */
function matchGlob(tokens: readonly GlobToken[], candidate: Uint8Array): boolean {
  let states = closeGlobStates(tokens, [0]);
  for (const value of candidate) {
    const next: number[] = [];
    for (const state of states) {
      const token = tokens[state];
      if (token === undefined || token.kind === "optional") continue;
      if (globTokenAccepts(token, value)) next.push(token.kind === "star" ? state : state + 1);
    }
    states = closeGlobStates(tokens, next);
    if (states.size === 0) return false;
  }
  return states.has(tokens.length);
}

function globTokenAccepts(token: Exclude<GlobToken, { kind: "optional" }>, value: number): boolean {
  if (token.kind === "byte") return token.value === value;
  if (token.kind === "star") return token.slash || value !== SLASH;
  return value !== SLASH && (token.set === undefined || token.set.has(value) !== token.negated);
}

function closeGlobStates(tokens: readonly GlobToken[], initial: readonly number[]): Set<number> {
  const states = new Set<number>();
  const pending = [...initial];
  while (pending.length > 0) {
    const state = pending.pop() as number;
    if (states.has(state)) continue;
    states.add(state);
    const token = tokens[state];
    if (token?.kind === "star") pending.push(state + 1);
    if (token?.kind === "optional") pending.push(state + 1, state + 1 + token.length);
  }
  return states;
}

/** Git LFS never treats a blob of this size or larger as a pointer. */
const GIT_LFS_POINTER_MAX_BYTES = 1024;
/** Pointer version identifiers that Git LFS accepts, including legacy aliases. */
const GIT_LFS_POINTER_VERSION =
  /^version[ \t]+(?:https?:\/\/git-lfs\.github\.com\/spec\/v1|https?:\/\/hawser\.github\.com\/spec\/v1|https?:\/\/git-media\.io\/v\/2)[ \t]*$/iu;

/**
 * Detect Git LFS pointer files by their spec shape: a small text blob whose first line names a
 * pointer version. Malformed or reordered keys after that line are still rejected, so truncated or
 * hand-edited pointers never publish as asset bytes, while ordinary text that merely mentions
 * Git LFS (for example `git-lfs` in a namespace or prose) remains readable.
 */
export function looksLikeGitLfsPointer(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength >= GIT_LFS_POINTER_MAX_BYTES) return false;
  const text = new TextDecoder().decode(bytes);
  const firstLine = text.replace(/^\s+/u, "").split(/\r?\n/u, 1)[0] ?? "";
  return GIT_LFS_POINTER_VERSION.test(firstLine);
}

/** File checks whose evidence a platform's `stat` reports meaningfully. */
interface FileCheckSupport {
  /** POSIX execute bits. Windows has none; Node synthesizes mode bits there. */
  executableBit: boolean;
  /**
   * Allocated blocks smaller than the size. NTFS stores small files inside the MFT with no
   * allocation, so Windows would report ordinary files as sparse.
   */
  allocatedBlocks: boolean;
}

const ANCHORED_FILE_CHECKS: FileCheckSupport = { executableBit: true, allocatedBlocks: true };

/** @internal Checks applied by the portable reader on the current platform. */
export function portableFileChecks(): FileCheckSupport {
  return process.platform === "win32"
    ? { executableBit: false, allocatedBlocks: false }
    : ANCHORED_FILE_CHECKS;
}

function unsafeFilesystemFileReason(
  stats: BigIntStats,
  maxBytes: number,
  checks: FileCheckSupport = ANCHORED_FILE_CHECKS,
): PortableReadFailure | undefined {
  if (!stats.isFile()) {
    return {
      message: "Only regular files can be read; found a special filesystem entry",
      reason: "special-file",
    };
  }
  if (stats.nlink !== 1n) {
    return {
      message: "Hard-linked files cannot be read; replace the link with a copy",
      reason: "hard-linked",
    };
  }
  if (checks.executableBit && (stats.mode & 0o111n) !== 0n) {
    return {
      message: "Executable files cannot be read; clear the executable permission bits",
      reason: "executable",
    };
  }
  if (stats.size > BigInt(maxBytes)) {
    return { message: "File exceeds the read size limit", reason: "too-large" };
  }
  if (checks.allocatedBlocks && stats.size > 0n && stats.blocks * 512n < stats.size) {
    return {
      message:
        "Sparse or filesystem-compressed files cannot be read; rewrite the file without holes",
      reason: "special-file",
    };
  }
  return undefined;
}

function unsupported(
  file: PortableAssetFileDescriptor,
  message: string,
  reason?: PortableReadFailureReason,
): TopikAssetDiagnostic {
  return unsupportedPath(file.path, message, reason);
}

function hasPortableMode(file: PortableAssetFileDescriptor): boolean {
  if (file.source === "git" || file.source === "filesystem") return file.mode === "100644";
  if (file.source === "archive") return file.mode === "0644";
  return file.mode === "100644" || file.mode === "0644";
}

/**
 * Read a file whose size was inspected, allocating for that size plus one byte: growth after
 * the stat is detected without an unbounded read, and the identity check afterwards rejects it.
 */
async function readInspectedFile(handle: FileHandle, size: bigint): Promise<Buffer> {
  const buffer = Buffer.alloc(Number(size) + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}

const SYMBOLIC_LINK_MESSAGE =
  "Symbolic links cannot be read; replace the link with the file or directory it names";

function procFdChild(parentFd: number, component: string): string {
  return `/proc/self/fd/${parentFd}/${component}`;
}

function unsupportedPath(
  path: string,
  message: string,
  reason?: PortableReadFailureReason,
): TopikAssetDiagnostic {
  const diagnostic = topikAssetDiagnostic("TOPIK_ASSET_FILE_TYPE_UNSUPPORTED", message, {
    descriptorVersion: TOPIK_PATH_VERSION,
    location: { path },
    recovery: "preserve-read-only",
  });
  if (reason !== undefined) failureReasons.set(diagnostic, reason);
  return diagnostic;
}

/** Keep the mutation evidence identical for bytes, Git boundaries, and Git attributes. */
function hasStableFileIdentity(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.nlink === after.nlink &&
    before.size === after.size &&
    before.ctimeNs === after.ctimeNs &&
    before.mtimeNs === after.mtimeNs
  );
}
