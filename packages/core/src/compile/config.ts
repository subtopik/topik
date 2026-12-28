import { posix, resolve } from "node:path";
import { parseDocument, isAlias, isNode, isMap, isSeq, isScalar } from "yaml";
import {
  createPortableReadSession,
  portableReadFailureReason,
  readPortableAssetFileInSession,
  type PortableReadSession,
} from "../assets/files";
import { hasLoneSurrogate, parseStrictTopikJson, TopikJsonDepthError } from "../assets/json";
import { isConfigurationPath, TOPIK_MANIFEST_LIMITS } from "../config/manifest";
import { PublicCompileError } from "./public-errors";

/**
 * Load the first conventional config file that exists, such as `wiki.yaml` then `wiki.json`,
 * with the same reader, limits and parser as an explicitly selected configuration.
 */
export async function readOptionalConfigFileWithPath(
  dir: string,
  candidates: readonly string[],
  session?: PortableReadSession,
): Promise<LoadedConfig | undefined> {
  for (const name of candidates) {
    try {
      return await readExactConfigFile(dir, name, session);
    } catch (error) {
      if (error instanceof PublicCompileError && error.id === "config-not-found") continue;
      throw error;
    }
  }
  return undefined;
}

class ConfigurationDepthError extends Error {}

/** Parse YAML or JSON configuration text with the same limits. */
export function parseConfigurationText(raw: string, json: boolean): unknown {
  return json
    ? parseStrictTopikJson(raw.replace(/^\uFEFF/u, ""), TOPIK_MANIFEST_LIMITS.maxDepth)
    : parseSafeConfigurationYaml(raw);
}

/** Load exactly one portable config, without conventional-name fallback. */
export async function readExactConfigFile(
  dir: string,
  path: string,
  session?: PortableReadSession,
): Promise<LoadedConfig> {
  if (!isConfigurationPath(path)) throw new PublicCompileError("config-invalid", path);
  const raw = await readConfigurationText(dir, path, session);
  try {
    return {
      path: posix.basename(path),
      value: parseConfigurationText(raw, path.endsWith(".json")),
    };
  } catch (error) {
    const tooDeep =
      error instanceof ConfigurationDepthError || error instanceof TopikJsonDepthError;
    throw new PublicCompileError("config-parse-failed", path, {
      reason: tooDeep ? "nested-too-deeply" : undefined,
    });
  }
}

export interface LoadedConfig {
  path: string;
  value: unknown;
}

export function configurationDirectory(dir: string, configFile?: string): string {
  if (configFile === undefined) return resolve(dir);
  if (!isConfigurationPath(configFile)) throw new PublicCompileError("config-invalid", configFile);
  return resolve(dir, posix.dirname(configFile));
}

export async function readConfigurationText(
  dir: string,
  path: string,
  session: PortableReadSession = createPortableReadSession(),
): Promise<string> {
  const result = await readPortableAssetFileInSession(session, {
    root: resolve(dir),
    path,
    maxBytes: TOPIK_MANIFEST_LIMITS.maxBytes,
  });
  if (!result.ok || result.value.bytes === undefined) {
    const missing = result.diagnostics.some(
      (diagnostic) => diagnostic.id === "TOPIK_ASSET_FILE_MISSING",
    );
    // Reader diagnostics are sanitized, but stay a non-enumerable debugging aid; the public
    // error carries only a fixed reason category.
    throw new PublicCompileError(missing ? "config-not-found" : "config-read-failed", path, {
      cause: new AggregateError(result.diagnostics, "Portable configuration read failed"),
      reason: missing ? undefined : portableReadFailureReason(result.diagnostics),
    });
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(result.value.bytes);
  } catch {
    throw new PublicCompileError("config-parse-failed", path);
  }
}

/** YAML core data only: no aliases, custom tags, duplicate keys, lone surrogates, or unbounded nesting. */
export function parseSafeConfigurationYaml(raw: string): unknown {
  if (Buffer.byteLength(raw) > TOPIK_MANIFEST_LIMITS.maxBytes)
    throw new Error("Configuration is too large");
  const document = parseDocument(raw, {
    schema: "core",
    // The parser compares each key with every earlier one; the walk below uses a set.
    uniqueKeys: false,
    strict: true,
  });
  // The parser recurses, and reports this error when nesting would overflow the stack.
  if (document.errors.some((error) => error.code === "RESOURCE_EXHAUSTION"))
    throw new ConfigurationDepthError("YAML exceeds maximum depth");
  if (document.errors.length || document.warnings.length) throw new Error("Invalid YAML");
  // As in the JSON parser, the root is at depth 1.
  const pending = [{ node: document.contents, depth: 1 }];
  while (pending.length) {
    const entry = pending.pop();
    if (!entry) break;
    const { node, depth } = entry;
    if (depth > TOPIK_MANIFEST_LIMITS.maxDepth)
      throw new ConfigurationDepthError("YAML exceeds maximum depth");
    if (isAlias(node)) throw new Error("Unsupported YAML structure");
    if (
      isNode(node) &&
      node.tag &&
      ![
        "tag:yaml.org,2002:map",
        "tag:yaml.org,2002:seq",
        "tag:yaml.org,2002:str",
        "tag:yaml.org,2002:int",
        "tag:yaml.org,2002:bool",
        "tag:yaml.org,2002:null",
        "tag:yaml.org,2002:float",
      ].includes(node.tag)
    ) {
      throw new Error("Unsupported YAML tag");
    }
    if (isMap(node)) {
      const keys = new Set<string>();
      for (const pair of node.items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== "string")
          throw new Error("Invalid mapping key");
        if (hasLoneSurrogate(pair.key.value)) throw new Error("Lone surrogate in mapping key");
        if (keys.has(pair.key.value)) throw new Error("Duplicate mapping key");
        keys.add(pair.key.value);
        pending.push({ node: pair.value as typeof document.contents, depth: depth + 1 });
      }
    } else if (isSeq(node)) {
      for (const child of node.items)
        pending.push({ node: child as typeof document.contents, depth: depth + 1 });
    } else if (isScalar(node) && typeof node.value === "string" && hasLoneSurrogate(node.value)) {
      // An escape such as "\uD800" is valid YAML, but compiled output cannot hold it.
      throw new Error("Lone surrogate in text");
    }
  }
  return document.toJS({ maxAliasCount: 0 });
}
