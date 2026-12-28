# Project manifest

The project manifest, `.topik.yaml`, declares a project's namespace, lists the source configurations to compile and declares the Persons that authors refer to. This page covers its fields, how its paths resolve, which files the compiler accepts, and the library functions that read it. Read it when you set up a project or compile one from your own code.

`topik compile`, `topik dev`, and the library's `compile`, `lint`, and `watch` APIs require `.topik.yaml` in the selected project directory:

```yaml
version: 1
namespace: example/documentation
sources:
  - kind: wiki
    config: docs/wiki.yaml
  - kind: collection
    config: guides/collection.yaml
  - kind: wiki
    config: handbook/reference/wiki.yaml
persons:
  - id: ada
    spec: { name: Ada Lovelace, email: ada@example.com }
```

| Field       | Meaning                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| `version`   | The manifest syntax version, `1`.                                                                             |
| `namespace` | The [project namespace](#project-namespace). Required.                                                        |
| `sources`   | The configurations to compile. Each entry has exactly `kind` (`wiki`, `collection` or `course`) and `config`. |
| `persons`   | Optional. The project's [Persons](#persons), which Guide, Course and Course page authors refer to.            |

Apart from the Persons, the manifest only points to configurations; it holds no content settings:

- Wiki identity, navigation and settings belong in each Wiki configuration, and collection settings in each collection configuration.
- Markdown, frontmatter and ordinary media are the source files.
- Generated JSON resources belong in compiler output.

`version: 1` versions only the manifest syntax. [Source writing](./source-writing.md) describes the source metadata and the project-writing APIs.

A Git checkout is not required. [Inside a Git checkout](#inside-a-git-checkout) describes what applies when there is one.

## Project namespace

`namespace` is required, even for projects without local assets. Choose a stable value such as `example/documentation`. Use the same value across checkouts and copies of one project, and a different value for an independent project. Namespaces are not registered or checked for global uniqueness.

The namespace must be nonblank portable text without leading or trailing whitespace, normalized to Unicode NFC, of at most 1,024 UTF-8 bytes.

Topik combines the namespace with each asset's **manifest-relative path** to generate the asset's identity. Changing the namespace changes every generated asset ID. Changing a Git remote or the checkout location does not. See [Assets](./assets.md#generated-identity) for the exact identity rules.

## Persons

`persons` lists the people who author the project's content. Each record has an `id`, optional string-valued `labels` and the complete Person `spec`: `name`, and optionally `email` and `bio`. Every source shares these records, so a Guide in one collection and a Course page can name the same author. Each `id` appears once. A compile emits each Person once, as a `Person` resource.

Every `authors` entry of a Guide, Course or Course page must name one of these ids, or the compile fails with `author-not-found`. A collection or Course configuration cannot declare `persons`; one that still does is refused with `config-invalid` naming the `persons` field.

## Discovery and paths

Run `topik compile ./project`. The compiler loads only the `.topik.yaml` in that exact directory and compiles only the sources it lists:

- A missing manifest produces an error with a minimal example. The compiler does not fall back to discovering conventional configuration files.
- Parent and nested manifests are not searched or loaded.
- `sources: []` compiles an empty project, even if conventional configuration files exist.

### Sources

The declared `kind` selects the configuration schema, regardless of the filename. For example, `config: docs/handbook.yml` selects that exact file and does not read a neighboring `wiki.yaml`. Configurations can be YAML (`.yaml` or `.yml`) or JSON. The schemas of different kinds may overlap; a configuration that is valid under its declared kind is accepted under that kind.

### Path resolution

| Path                         | Relative to                            |
| ---------------------------- | -------------------------------------- |
| A source's `config`          | The directory containing the manifest. |
| Paths inside a configuration | That configuration's directory.        |
| Media references in Markdown | The Markdown document.                 |

The working directory never affects resolution. Paths inside a configuration and media references must also stay within their local containment rules.

A `config` path uses normalized, portable `/` spelling. The compiler rejects absolute paths, URLs, traversal, duplicate declarations, case and Unicode aliases, and unsafe file types. Two sources may share or nest directories, and may read the same file; [links between pages](./navigation.md#links-between-pages) then stay within their own source.

The location for new media is a setting of each local configuration: see [New media destination](./assets.md#new-media-destination).

### File rules

The manifest and each selected configuration must be a regular, non-executable file, reached without symlinks, with a single hard link and no content filter.

- On Linux the compiler loads these files through descriptor-anchored traversal.
- On macOS and Windows it uses the portable mode described in [Source filesystem safety](./index.md#source-filesystem-safety) by default. With file safety `anchored` (CLI `--file-safety anchored`) the read fails with reason `platform-unsupported`, which the CLI reports as one platform-requirement message.

### Limits and syntax

- The manifest and each selected configuration are limited to 1 MiB.
- A compiled resource is limited to 24 MiB of JSON. Only a Wiki with a navigation of tens of thousands of pages can reach this; it fails with `resource-too-large` at its configuration.
- A manifest lists at most 1,000 sources.
- Configuration nesting is limited to 68 levels, where each list, mapping and value inside another is one level. This is enough for the 32 levels that [Wiki navigation](./navigation.md#choose-navigation-containers) can nest. A source configuration that nests deeper fails with the reason `nested-too-deeply`.
- YAML uses core data types. Duplicate keys, aliases and custom tags are rejected. Text in YAML or JSON cannot contain half of a surrogate pair, such as `"\uD800"`; write the character itself or both halves.
- Unknown fields, unknown kinds, unsupported versions and missing sources are errors.

### Errors

A configuration failure identifies the zero-based `sources[index]`, the declared kind and the safe manifest-relative config path. The compiler never substitutes a nearby configuration. A failure in a source's own files, such as invalid page frontmatter, reports that file's manifest-relative path and any offending field.

A file that cannot be read fails with the ID `config-read-failed` and a fixed explanation, available as the error's `reason`:

`executable`, `hard-linked`, `symbolic-link`, `special-file`, `too-large`, `git-lfs-pointer`, `git-filtered`, `git-submodule`, `platform-unsupported` or `changed-during-read`.

The message never includes absolute paths.

#### Classify a failure

Compilation throws three unrelated error classes. `classifyCompileFailure(error)` answers who has to act, without `instanceof` checks:

```ts
import { classifyCompileFailure, compileManifest } from "@topik/core";

try {
  await compileManifest({ dir: projectRoot });
} catch (error) {
  const failure = classifyCompileFailure(error);
  // { kind: "asset", reason: "git-lfs-pointer" }
}
```

| `kind`          | Meaning                                                                                                                                      | Thrown as                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `configuration` | The manifest or a source configuration is missing or invalid.                                                                                | `PublicCompileError`                            |
| `content`       | A document the project reads is missing, misnamed or invalid.                                                                                | `CompileError`, `PublicCompileError`            |
| `asset`         | A local image or download that a document references was refused.                                                                            | `AssetCompilationError`                         |
| `environment`   | The platform or a file that changed during the read prevented a safe read. Another machine or a retry can succeed.                           | Either class, with one of the two reasons below |
| `tool`          | The compiler or the calling program failed (`manifest-source-failed`, `reference-targets-invalid`). The author cannot fix it in the project. | `PublicCompileError`                            |
| `unknown`       | The value is not an error the compiler raises.                                                                                               | Anything else                                   |

The result also carries the `id` and `location` of a `PublicCompileError`, and the `reason` of a refused file read when one is known. The reasons `platform-unsupported` and `changed-during-read` make the kind `environment`; every other reason describes the author's own file and leaves the kind as it is.

An `AssetCompilationError` raised for a compiler invariant, such as an invalid name from a custom name generator, is also reported as `asset`.

### Inside a Git checkout

A checkout is optional, and Git does not have to be installed: the compiler never runs it. It reads `.gitattributes` files itself, to refuse a manifest, configuration or local asset file whose content Git stores in another form than the one on disk. Markdown sources are not checked.

- Such a file must have no effective `filter` (including Git LFS) or `working-tree-encoding` attribute, or its read fails with `git-filtered`. Unrelated rules, such as `design/**/*.psd filter=lfs`, do not affect other files.
- Rules come from the `.gitattributes` files in the project. When the project is inside a Git checkout, the files in the directories above it apply too, up to the top of that checkout. Like Git, the search does not cross into another filesystem. Patterns match as they do in Git.
- A `.gitattributes` file above the project that is a symbolic link, cannot be read or is larger than 128 KiB is skipped. In the project, such a file fails the reads it applies to.
- It must not be inside a submodule or nested worktree below the project directory, or its read fails with `git-submodule`. The project directory itself can be one.
- The [file rules](#file-rules) apply as well: a regular, non-executable file with a single hard link, reached without symbolic links below the project directory. On Windows, where there are no executable bits, the executable rule does not apply. Symbolic links above the project directory, such as `/home` linking to `/var/home`, are allowed.

The compiler does not see attributes set only in `.git/info/attributes`, in a file named by `core.attributesFile`, or in a `.gitattributes` that is not checked out. It matches patterns case-sensitively, whatever `core.ignoreCase` says, and does not recognize a submodule whose directory has no `.git` entry. On macOS it matches the names of directories above the project in their composed Unicode form, whatever `core.precomposeUnicode` says. A Git LFS pointer is refused by its content in every case.

## Library usage

```ts
import { compile, compileManifest, loadTopikManifest } from "@topik/core";

const result = await compile({ dir: projectRoot });
const manifest = await loadTopikManifest(projectRoot);
const project = await compileManifest({ dir: projectRoot });
```

| Export                                                                                                           | Purpose                                            |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `topikManifestSchema`, `topikManifestSourceSchema`, `parseTopikManifest`, `TopikManifest`, `TopikManifestSource` | The public manifest contract.                      |
| `discoverManifestSources`                                                                                        | Loads the declaration descriptors.                 |
| `compileManifest`                                                                                                | Compiles the project and returns its `provenance`. |

`provenance` lists the sources in declaration order. Each entry has the kind, config path, local directory, project namespace, resolved new-media destination, and the authored resource keys mapped to manifest-relative source paths.

`assetSourcePaths` maps each generated local Asset name to the manifest-relative path of its source file. See [Find an asset's source file](./assets.md#find-an-assets-source-file).

### Compile one source without a manifest

`compileWiki`, `compileGuides` and `compileCourse` compile a single source. They do not read or require a manifest:

```ts
import { compileWiki, createProjectAssetNameGenerator } from "@topik/core";

const wiki = await compileWiki({
  dir: projectRoot,
  configFile: "docs/handbook.yml",
  assets: {
    generateName: createProjectAssetNameGenerator({
      projectRoot,
      projectNamespace: "example/documentation",
    }),
  },
});
```

- `persons` gives `compileGuides` and `compileCourse` the Person resources their authors refer to, since they do not read the manifest that declares them. The Persons are part of the result. Without them, a source that names an author fails with `author-not-found`.
- `configFile` is optional. Without it, they discover the conventional configuration file of the single source, such as `wiki.yaml`, `wiki.yml` or `wiki.json`, and read it with the same rules as a selected configuration.
- `fileSafety` works as it does for `compile`.
- `assets.generateName` receives the resolved absolute asset path and owns the naming policy. It is required only when the compiler discovers local assets.
- `createProjectAssetNameGenerator` uses the explicit project root and namespace to produce the same IDs as a manifest build with those values, including for nested configurations. You can supply your own callback in its place.
- With any callback, the compiler validates files, checks name collisions, emits payloads, and rewrites references.

See [Standalone asset naming](./assets.md#standalone-asset-naming).

## Assets and output

All declared sources share one asset compilation pass, which uses the manifest namespace and manifest-relative paths:

| Situation                                                      | Asset identity                                   |
| -------------------------------------------------------------- | ------------------------------------------------ |
| One file referenced from overlapping sources                   | One identity.                                    |
| Different paths                                                | Different identities.                            |
| Identical bytes at different paths                             | Different identities; the bytes are stored once. |
| Sources reordered, or a configuration renamed in its directory | IDs preserved.                                   |
| An asset moved                                                 | Its ID changes.                                  |

Compilation rejects conflicting authored resource identities and paths, then validates the complete semantic and materialization inventories. The CLI stages one complete output generation. A failed manifest, source or validation leaves prior successful output unchanged. Compilation never writes authoring files.
