---
title: Resources
description: Compile authored files into typed resources and validate the generated output.
---

# Resources

This page explains what a resource is, how to compile source files into
resources with the CLI or the library, how to validate the result, and which
file safety rules apply to the files the compiler reads. Read it when you set up
a Topik project or consume its compiled output.

A resource describes a piece of content independently of the application that
stores or displays it. Every resource has `apiVersion`, `type`, `name`, and a
kind-specific `spec`.

For example, this is a valid guide resource in YAML:

```yaml
apiVersion: v1
type: Guide
name: getting-started
spec:
  title: Getting started
  slug: getting-started
  content:
    format: topik
    value: "# Getting started\n\nKeep a **backup**."
```

The same envelope can be represented as JSON. `@topik/schema` provides JSON
schemas and TypeScript types; `@topik/core` validates resource envelopes.

## Source files and compiled resources

Authors work with Markdown, local configurations, and a
[project manifest](./manifest.md). The compiler produces resources from those
files:

| Source                                   | Output                                                     |
| ---------------------------------------- | ---------------------------------------------------------- |
| `wiki.yaml` and pages in navigation      | One `Wiki` plus its `WikiPage` resources.                  |
| `collection.yaml` and its Markdown files | A `Guide` for each Markdown file.                          |
| `course.yaml` and declared module pages  | A `Course`, its `CourseModule` and `CoursePage` resources. |
| Supported local images and downloads     | Generated `Asset` resources and payloads.                  |

Each source kind finds its Markdown differently:

- A wiki reads the pages listed in its navigation, including nested paths.
- A guide collection reads the Markdown files directly in its directory, or
  the files its `include` and `exclude` patterns select. See
  [Choose the guide files](#choose-the-guide-files).
- A course reads the Markdown paths declared in its module hierarchy. It does
  not discover files by directory.

Configuration files can use `.yaml`, `.yml` or `.json`. Markdown inputs can use
`.md` or `.mdx`; the `.mdx` extension does not enable executable MDX.

The project manifest declares the Person records that Guide, Course and Course
page authors refer to; see [Persons](./manifest.md#persons). See
[Source writing](./source-writing.md) for Course source layout, source metadata
and reviewed project edits.

## Compile a wiki

Create a directory with `.topik.yaml`, `wiki.yaml`, and `index.md`:

```text
handbook/
  .topik.yaml
  wiki.yaml
  index.md
```

Declare the Wiki in `.topik.yaml`:

```yaml
version: 1
namespace: example/handbook
sources:
  - kind: wiki
    config: wiki.yaml
```

Configure `wiki.yaml`:

```yaml
id: handbook
title: Handbook
navigation:
  - index
```

Write ordinary [Topik Markdown](../content/content-design.md) in `index.md`.
Then install and run the CLI. Topik releases are published under the `alpha`
tag, so install from it:

```sh
npm install @topik/cli@alpha
npx topik compile ./handbook --validate
npx topik validate ./handbook/.topik
```

Two commands help with the source files:

- `npx topik init ./handbook` writes these three files and refuses to overwrite
  any of them. It also writes an `AGENTS.md` with instructions for coding
  agents. If one already exists, init updates its Topik section and otherwise
  leaves the file as it is. Pass `--namespace` for another project namespace.
- `npx topik format ./handbook` rewrites the project's Markdown in the canonical
  form. With `--check` it only lists the files that would change. In a project
  directory it formats the files the sources read, so a repository readme or
  other Markdown beside them is left alone.

Use [Navigation](./navigation.md) to add folders, groups, page links, and routes.
If the source includes local assets, see [Assets](./assets.md) for project
namespaces and delivery.

## Compile a guide collection

A `collection.yaml` identifies the collection:

```yaml
id: tutorials
title: Tutorials
```

Put guide Markdown files beside that configuration and declare it in `.topik.yaml`:

```yaml
version: 1
namespace: example/tutorials
sources:
  - kind: collection
    config: collection.yaml
```

Run `topik compile` on the manifest directory. Each Markdown file becomes one
Guide:

- The filename supplies the guide slug.
- The resource name combines the collection ID and the slug.
- The displayed title is the first heading, unless a frontmatter `title`
  overrides it.

Filename-derived slugs must use lowercase letters, digits and single hyphens,
such as `getting-started.md`, and the collection ID, a hyphen and the slug must
fit in 63 characters. Other filenames fail with `guide-name-invalid` at that
file, unless its frontmatter supplies both `id` and `slug`, or
the file is [never a guide by name](#choose-the-guide-files). Two
files that produce the same Guide identity, such as `intro.md` and `intro.mdx`,
fail with `guide-duplicate`, which names both files.

### Choose the guide files

By default a collection reads the `.md` and `.mdx` files beside
`collection.yaml` and no subdirectories. `include` and `exclude` change that:

```yaml
id: tutorials
title: Tutorials
include:
  - "*.md"
  - "basics/**/*.md"
exclude:
  - "basics/drafts/**"
```

- A pattern is a path relative to `collection.yaml`, with `/` separators.
  `*` and `?` match within one path segment, and a `**` segment matches any
  number of directories. Other glob syntax is refused.
- A file is a guide when an `include` pattern matches it and no `exclude`
  pattern does. Without `include`, the patterns are `*.md` and `*.mdx`.
- Only `.md` and `.mdx` files become guides, whatever the patterns match.
- A collection never reads `node_modules`, files or directories whose name
  starts with a dot, or directories reached through a symbolic link.
- A directory that cannot be read fails with `directory-read-failed`. An
  `exclude` pattern for everything in it, such as `basics/drafts/**`, leaves it
  unread.
- The patterns do not know about other sources. If they reach a directory that
  belongs to a Wiki or another collection, exclude it.

Folders only organise files. The slug still comes from the filename, so
`basics/setup.md` in the collection above is the guide `tutorials-setup`, and
two files with the same name in different folders fail with `guide-duplicate`.

A folder's landing page is the one exception: a file named `index` or `readme`
(in any letter case, so also `README.md`) in a folder below the collection
directory takes the name of its folder. `basics/index.md` is the guide
`tutorials-basics`, and a link to `./basics/` selects it by the
[folder landing rules](./navigation.md#folder-landing-pages). `index.md` beside
`collection.yaml` keeps the slug `index`.

Some Markdown files are never guides by name:

- A file named in capitals, such as `AGENTS.md`, `CHANGELOG.md` or `FAQ.md`,
  is left out, in every folder: its name has an uppercase letter and no
  lowercase one. `Changelog.md` is not left out and fails with
  `guide-name-invalid`. Name a guide `faq.md`.
- The usual repository files are left out without a message: `AGENTS`,
  `AUTHORS`, `CHANGELOG`, `CLAUDE`, `CODE_OF_CONDUCT`, `CONTRIBUTING`, `GEMINI`,
  `GOVERNANCE`, `LICENSE`, `MAINTAINERS`, `NOTICE`, `SECURITY` and `SUPPORT`.
  Any other capital-named file that the patterns select, such as `FAQ.md`,
  produces the warning `guide-left-out`, because it may be a guide with the
  wrong name. Rename it in lowercase, or add it to `exclude` to silence the
  warning. The warning does not fail `topik compile` or `topik lint`.
- `README.md` and `README.mdx` beside `collection.yaml` are left out too,
  unless the file's frontmatter sets both `id` and `slug`. A repository readme can therefore sit beside the
  guides. In a folder below, `README.md` is that folder's landing page; exclude
  it if it is not Topik Markdown.

## Multi-source projects

The [project manifest](./manifest.md) can list several Wiki and collection
configurations, and the compiler processes them together. Each local
configuration keeps its own settings and relative content paths.

## Compilation options and output

Compilation validates source and unresolved internal wiki links by default.
`topik compile` accepts these options:

| Option                   | Effect                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `--validate`             | Also checks the generated resource envelopes against their schemas.                                          |
| `--dry-run`              | Lists output paths without writing files.                                                                    |
| `--out-dir <dir>`        | Writes the output to a separate directory.                                                                   |
| `--links <policy>`       | Sets how unresolved wiki links and local guide fragments are handled: `error` (default), `warning` or `off`. |
| `--file-safety anchored` | Refuses to run where anchored file access is unavailable (see below).                                        |

An `--out-dir` directory may already exist if it is empty. The CLI replaces a
non-empty directory only when it holds a previous compilation. Published
directories have mode `0755` and files `0644`, so another user, such as a web
server, can read them. [Compiled output](./assets.md#compiled-output) describes
the output tree.

`topik compile`, `topik lint`, `topik format`, `topik dev` and `topik validate`
run on Linux, macOS and Windows. Off Linux, `compile`, `lint`, `format` and
`dev` read project files and publish output with the weaker
[portable file safety](#source-filesystem-safety) and print one notice saying
so. Pass them `--file-safety anchored` to refuse instead; the CLI then exits
with a message naming the Linux requirement. `topik validate` reads the files it
is given by path and takes no `--file-safety` option.

### Source errors

- Markdown inputs must be valid UTF-8. Invalid bytes fail with
  `document-encoding-invalid` at that file; the compiler does not replace them.
- A Markdown file over 4 MiB fails with `document-too-large` at that file.
- Unknown top-level configuration keys are retained for source tools. A
  top-level key that looks like a misspelling of a known key, such as
  `navigaton` or `Title`, fails with `config-field-unknown`.
- A Wiki `theme` accepts only `colors` (`primary`, `light`, `dark`) and
  `appearance` (`default`). Any other key in it, such as `apperance`, fails with
  `config-field-unknown` naming the key, such as `theme.apperance`.
- Configuration and frontmatter failures report the offending field, such as
  `navigation[2].title`, when one can be identified.

## Validate resources

`topik compile --validate` checks the resource envelopes it generates.
`topik validate` checks resources that already exist:

```sh
npx topik validate ./handbook/.topik
```

It accepts resource files or directories containing JSON, JSONL, or YAML, and
reports each failing file, resource, and JSON pointer.

- When walking a directory it skips `node_modules` and dot-directories, unless
  one is the path you pass.
- It does not follow symbolic links in a directory. It names each one it skips
  on stderr, which does not fail the run.
- It exits with status 1 when it finds no resources to validate, so a check that
  points at the wrong directory does not pass. This includes the output of a
  project with `sources: []`.
- Given a compilation output directory, it validates the envelopes under
  `resources/` and skips the `materialization.json` and `semantic.json`
  inventories.

### Graph and content checks

By default `topik validate` checks each resource against its schema on its own.
Two opt-in flags add more checks, and both can be combined:

- `--graph` checks the loaded resources as one complete set. Each `type/name`
  must be unique, and each by-name reference in the table below must name a
  resource in the set. A Course must list exactly the CourseModules whose
  `spec.course` names it, once each, and a CourseModule exactly the CoursePages
  whose `spec.module` names it; otherwise the check reports
  `membership-inconsistent`. Use it on a whole compilation output; a directory that
  holds only part of a project reports every reference to a resource it leaves
  out.
- `--content` checks the `spec.content.value` of each `CoursePage`, `Guide` and
  `WikiPage` whose content format is `topik`, with the same source checks that
  compilation applies, and reports each content error with its line.

| Reference checked by `--graph`                                | Must name          |
| ------------------------------------------------------------- | ------------------ |
| A Wiki navigation `page` entry                                | Its `WikiPage`     |
| A `WikiPage` `spec.wiki`                                      | Its `Wiki`         |
| A `CourseModule` `spec.course`                                | Its `Course`       |
| A `CoursePage` `spec.module`                                  | Its `CourseModule` |
| A `Course` `spec.modules` entry                               | A `CourseModule`   |
| A `CourseModule` `spec.pages` entry                           | A `CoursePage`     |
| A `spec.authors` entry of a `Course`, `CoursePage` or `Guide` | A `Person`         |

These problems are reported like schema errors, with the file, resource and
JSON pointer, and make the command exit with status 1.

### JSON report

`--json` prints one JSON document on stdout in place of the human-readable
report. The exit status is the same in both modes: 0 when there are resources
and everything is valid, 1 otherwise, with a one-line summary on stderr. The
document has this shape (version 1):

```json
{
  "version": 1,
  "valid": false,
  "resources": 2,
  "checks": ["schema", "graph"],
  "diagnostics": [
    {
      "check": "graph",
      "id": "reference-unresolved",
      "file": "resources/CoursePage/welcome.json",
      "resource": "CoursePage/welcome",
      "pointer": "/spec/authors/0",
      "message": "must reference a Person in the resource set; Person/alice is missing"
    }
  ],
  "skippedSymlinks": []
}
```

`resources` counts the resources that were loaded and validated, and `checks`
lists the checks that ran. `skippedSymlinks` lists the symbolic links that were
not followed; they do not affect `valid`. Every diagnostic has all six fields:

- `check` is `schema`, `graph` or `content`, or `read` for a file or target
  that could not be read or parsed, or a target without resources. For `read`,
  `resource` and `pointer` are `null`, and `file` is `null` when the target
  itself failed.
- `id` is a stable identifier such as `resource-invalid`, `resource-duplicate`,
  `reference-unresolved`, `membership-inconsistent`, `content-invalid`,
  `resource-json-invalid`, `resource-encoding-invalid` for a file that is not
  UTF-8, `resource-name-invalid` for a file or directory name that is not UTF-8,
  or `resource-none-found`, or `null` when there is none.
- `file`, `resource`, `pointer` and `message` are reduced to the same safe
  labels as the human-readable report.

## Use the compiler as a library

```ts
import { compileWiki, createProjectAssetNameGenerator, validateResources } from "@topik/core";

const result = await compileWiki({
  dir: "./docs",
  // Local images and downloads need generated names; a page with one fails without this.
  assets: {
    generateName: createProjectAssetNameGenerator({
      projectRoot: "./docs",
      projectNamespace: "example/docs",
    }),
  },
});
const validation = validateResources(result.resources);
if (!validation.valid) throw new Error(JSON.stringify(validation.errors));
console.log(result.resources.map((resource) => `${resource.type}/${resource.name}`));
```

Choose the entry point by what you compile:

| Function        | Compiles                              | Reads `.topik.yaml` |
| --------------- | ------------------------------------- | ------------------- |
| `compile`       | The sources declared in the manifest. | Yes                 |
| `compileWiki`   | One standalone wiki.                  | No                  |
| `compileGuides` | One standalone guide collection.      | No                  |

The result contains resources, asset payloads, diagnostics, and the semantic
and materialization inventories. The library returns these in memory; the CLI
writes the complete output tree.

Three functions validate resources. All return errors in the same shape:

- `validateResources(resources)` checks resource envelopes. It does not check
  every filesystem byte or every possible application relationship.
- `validateResourceGraph(resources)` adds the `--graph` checks for a complete
  set. Each of its errors also carries the `index` of its resource in the list.
- `validateResourceContent(resources)` adds the `--content` checks.

Keep the generated inventories and payloads with the resources when
transferring a compilation. [Assets](./assets.md#compiled-output) explains that
output boundary.

## Source filesystem safety

The compiler reads only regular files inside the source directory. How firmly
it can enforce that depends on the platform, and compilation is never a
security boundary against another process that can modify the source tree or
its ancestors. Compile from a trusted workspace.

### Rules for source files

Markdown inputs and conventionally discovered Wiki and Guide collection
configurations must be regular files that stay within their source directory.
The compiler checks both the lexical and the resolved path, and reads the same
file it checked.

| Case                                                                                       | Result                                     |
| ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| The source directory, or anything below it, is a symlink                                   | Rejected.                                  |
| A symlink above the source directory, such as macOS's `/var` path or a symlinked `/home`   | Accepted on every platform.                |
| A name the volume stores in another Unicode normalization form, such as decomposed on HFS+ | Accepted.                                  |
| A name that differs in case                                                                | Rejected.                                  |
| A dangling symlink, or a file removed while the directory is read                          | Reported like any other non-regular entry. |

[Manifest and explicitly selected configuration files](./manifest.md), Course
configurations, and [local assets](./assets.md#file-and-output-constraints)
have separate, stricter file rules and the
[Git checkout rules](./manifest.md#inside-a-git-checkout).

### Anchored and portable reads

On Linux the compiler makes **anchored reads**. It opens every component of the
canonical path through held directory descriptors without following links, so a
directory replaced with a symlink during the read cannot redirect it. Anchored
reads require an accessible `/proc/self/fd`. If it is unavailable, compilation
fails with `file-safe-read-unsupported`; the compiler does not fall back to
pathname reads. Anchored reads do not provide an immutable snapshot of file
contents.

On macOS, Windows and other non-Linux systems the compiler makes **portable
reads**. It checks pathnames and verifies the identity of the opened file.
Portable reads reject ordinary traversal and static symlink escapes, but cannot
guarantee containment against a process that mutates the source tree
concurrently.

For manifests, selected configurations, Course configurations and local assets,
a portable read:

- inspects each path component at and below the source directory without
  following links;
- requires the opened handle to be the inspected file;
- requires the resolved path to equal the lexical one;
- inspects the whole path again after the read.

On Windows, two checks do not run because its file metadata cannot support
them: the executable permission bits (Node synthesizes mode bits there) and the
sparse-file check (NTFS reports no allocation for small files stored in the
file table).

### Refuse portable reads

The file safety setting decides whether the weaker portable reads are
acceptable. Set it with the `fileSafety` option of `compile`, `lint` and
`watch`, or with `--file-safety` on the CLI. It has no effect on Linux.

| File safety                                 | Off Linux                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `portable` (default, `DEFAULT_FILE_SAFETY`) | Portable reads.                                                                                                                 |
| `anchored`                                  | Reads of the manifest, selected configurations, Course configurations and local assets fail with reason `platform-unsupported`. |

Link resolution is the same in both modes: an extensionless link such as
`[Next](./next)` resolves to a declared page when no file named `next` exists.

### Publishing output

`topik compile --out-dir` publishes with the same platform split. On Linux,
publication is descriptor-anchored. On other platforms it is portable: the CLI
stages the complete generation in a sibling temporary directory, verifies it,
proves that an existing output is a previous compilation, and renames the new
generation into place. It refuses a symlinked or foreign target. The Astro
integration writes its `blobs/` build output through the same code.

Symbolic links in the output path follow the rule for source files when the
output directory lies inside the project directory, which includes the default
`.topik`:

| Link in the output path                                                | Result                                                          |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- |
| Above the project directory, such as a symlinked `/home`               | Accepted on every platform.                                     |
| The project directory itself, or a directory between it and the output | Refused on every platform; nothing is written through the link. |

For an output directory outside the project directory the platforms differ.
Linux refuses a link anywhere in the path as you give it, so pass the real
path. macOS and Windows follow links above the output directory, because
system paths such as `/var` and `/tmp` are links there.

## Migrate from 0.1.0-alpha.8

When you upgrade from `0.1.0-alpha.7`, follow
[its steps](#migrate-from-010-alpha7) too.

1. Install every `@topik/*` package from the `alpha` tag, such as
   `npm install @topik/cli@alpha`, so the packages match.
2. Compile the project once and fix what fails:
   - A card on a Course page whose `href` names no declared page, or a relative
     link in a Guide such as `./missing`, fails with `link-page-not-found`. In a
     Course, this includes application URLs such as `/account`; write the full
     URL.
   - An external link in a Wiki navigation that contains a username or password
     is refused. Remove them from the URL.
   - A Markdown file over 4 MiB fails with `document-too-large`. Split the page.
   - Attributes set only in `.git/info/attributes` or in a file named by
     `core.attributesFile` have no effect. Move them to a
     [`.gitattributes` file](./manifest.md#inside-a-git-checkout) in the checkout.
3. A script that runs `topik validate` must point at a directory with resources.
   The command exits with status 1 when it finds none, and when a resource file
   is not valid UTF-8.
4. Code that passes `gitExecutable` to `compile()`, `lint()`, `watch()`,
   `readPortableAssetFile()` or a standalone compiler must drop that option. The
   reasons `git-evidence-unavailable` and `git-repository-untrusted` are gone.
5. Preview clients of `topik dev` must require `topik-preview/3` and
   [pair](https://github.com/subtopik/topik/blob/main/docs/preview-protocol.md#pairing) before they read resources, events or
   blobs.
6. TypeScript code that tells Wiki tabs or dropdowns apart with
   `"children" in node` must check `node.children !== undefined`, or call
   `hasWikiNavChildren` from `@topik/core`.

## Migrate from 0.1.0-alpha.7

1. Use Node.js 22.22 or later.
2. Install every `@topik/*` package from the `alpha` tag, such as
   `npm install @topik/cli@alpha`, so the packages match.
3. Run `npx topik migrate` in the project directory to create or update the
   Topik section of `AGENTS.md`.
4. Compile the project once and fix what now fails:
   - A misspelled top-level configuration key or Wiki `theme` key fails with
     `config-field-unknown`.
   - A collection leaves out Markdown named in capitals, such as `FAQ.md`. Rename
     the file in lowercase to keep it as a guide.
   - Two pages with the same frontmatter `id`, or two Course pages with the same
     `slug` in one module, fail with `frontmatter-invalid` at the second page.
   - A Wiki page `source` containing `#`, `%`, `?`, `:` or a backslash, or a link
     `href` that is not a valid URI, fails with `config-invalid`.
   - A card on a Course page whose `#fragment` names a missing section fails
     with `link-fragment-not-found`.
   - A Wiki or Guide page that is not valid UTF-8 fails with
     `document-encoding-invalid`.
5. Tools that read diagnostics must stop adding the frontmatter length to
   `lines`: content diagnostics count lines from the top of the file.
6. Code that calls `lint()` must treat every entry of its new `failures` list as
   an error. A source that cannot be read, or an image or download that cannot
   be compiled, is reported there instead of being thrown.
7. Courses are ordered by their lists, as Wikis are by their navigation:
   - In each Course configuration, sort `modules` by their old `order`, then
     delete `order` from every module.
   - In each module, sort `pages` by the old `order` in the page frontmatter,
     then delete `order` from every page. Pages with equal `order` keep their
     listed order.
   - A source that still has `order` fails with `course-order-removed` naming
     the file and field, so nothing is reordered silently.
   - Compiled `Course` resources carry `spec.modules` and `CourseModule`
     resources carry `spec.pages`, in reader order. `spec.order` is gone from
     `CourseModule` and `CoursePage`.
   - `courseNavigation` is gone from compile results, discovery and preview
     state. Preview clients require `topik-preview/3` and read the lists.
   - Source-writing callers list a new page in its module, or a new module in
     its Course, and include an update of that parent.
