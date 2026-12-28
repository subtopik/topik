export const ASSET_API_VERSION = "v1" as const;
export const ASSET_TYPE = "Asset" as const;
export const ASSET_SCHEMA_ID = "https://topik.dev/schemas/asset/v1.json" as const;
export const TOPIK_JSON_VERSION = "topik-json-v1" as const;
export const TOPIK_PATH_VERSION = "topik-path-v1" as const;
export const TOPIK_ASSET_REFERENCE_VERSION = "topik-asset-reference-v1" as const;
export const TOPIK_MATERIALIZATION_VERSION = "topik-materialization-v1" as const;
export const TOPIK_ASSET_NAME_VERSION = "topik-asset-name-v1" as const;
export const TOPIK_BLOB_OUTPUT_PREFIX = "blobs" as const;

export const TOPIK_PATH_V1_DESCRIPTOR = {
  collisionNormalization: "toNFKC_Casefold",
  id: TOPIK_PATH_VERSION,
  localReferenceEncoding: "rfc3986-utf8-upper-v1",
  maxComponentUtf8Bytes: 255,
  maxComponents: 64,
  maxRepositoryPathUtf8Bytes: 768,
  normalizationSensitiveExclusion: "unicode-17-new-marks",
  storageNormalization: "NFC",
  unicodeVersion: "17.0.0",
} as const;

export const TOPIK_ASSET_LIMITS = {
  /** One Asset descriptor. */
  maxDescriptorBytes: 1_048_576,
  /**
   * Any other serialized resource. Content is at most 1,000,000 UTF-16 units, and JSON writes a
   * unit in at most 6 bytes (`\u0001`): 6 MB. The other fields come from at most 1 MiB of
   * frontmatter and 1 MiB of configuration, and escapes with indentation write a byte of either
   * in at most 8: 16 MiB. That is under 22 MiB. Only a Wiki's navigation can exceed the limit.
   */
  maxResourceBytes: 24 * 1_048_576,
  maxAssetBytes: 268_435_456,
  maxAssets: 10_000,
  maxJsonDepth: 8,
  maxComponentUtf8Bytes: 255,
  maxComponents: 64,
  maxRepositoryPathUtf8Bytes: 768,
} as const;
