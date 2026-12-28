import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const publicPackages = [
  "@topik/remark-tags",
  "@topik/content",
  "@topik/schema",
  "@topik/core",
  "@topik/content-react",
  "@topik/cli",
  "@topik/codemod",
];

const root = join(import.meta.dirname, "..");

/** Pack the packages whose version is not published yet into `packDirectory`, with their plan. */
export function packAlpha({
  packDirectory,
  cwd = root,
  temporaryDirectory = process.env.RUNNER_TEMP ?? tmpdir(),
  run = runCommand,
  ref,
} = {}) {
  const versions = validateWorkspace(cwd);
  if (ref !== undefined) validateReleaseRef(ref, versions);
  const releaseDirectory = mkdtempSync(join(temporaryDirectory, "topik-alpha-"));
  const planPath = join(releaseDirectory, "publish-plan.json");

  run("vp", ["exec", "changeset", "publish-plan", "--output", planPath], { cwd });
  const releases = validatePlan(readJson(planPath), versions);

  run(
    "vp",
    ["exec", "changeset", "pack", "--from-publish-plan", planPath, "--out-dir", packDirectory],
    { cwd },
  );
  const packedReleases = validatePlan(
    readJson(join(packDirectory, "publish-plan.json")),
    versions,
    packDirectory,
  );

  if (releaseSignature(releases) !== releaseSignature(packedReleases)) {
    throw new Error("The packed Changesets plan does not match the selected releases");
  }
}

/**
 * Publish what `packAlpha` packed. This runs with npm credentials in a job that installs nothing,
 * so it must not use a dependency or the built packages. It does not trust the job that packed.
 */
export function publishAlpha({ packDirectory, cwd = root, run = runCommand, ref } = {}) {
  const versions = validateWorkspace(cwd);
  if (ref !== undefined) validateReleaseRef(ref, versions);
  const releases = validatePlan(
    readJson(join(packDirectory, "publish-plan.json")),
    versions,
    packDirectory,
  );
  for (const { name, version, tarballPath } of releases) {
    console.log(`Publishing ${name}@${version} with tag alpha`);
    run(
      "npm",
      [
        "publish",
        tarballPath,
        "--ignore-scripts",
        "--provenance",
        "--access",
        "public",
        "--tag",
        "alpha",
      ],
      { cwd },
    );
  }
}

function validateWorkspace(cwd) {
  const preState = readJson(join(cwd, ".changeset", "pre.json"));
  if (preState.mode !== "pre" || preState.tag !== "alpha") {
    throw new Error("Changesets must be in alpha prerelease mode");
  }
  // Changesets 3 moves applied prerelease notes into .changeset/pre/.
  const pendingChangesets = readdirSync(join(cwd, ".changeset")).filter(
    (name) => name.endsWith(".md") && name !== "README.md",
  );
  if (pendingChangesets.length > 0) {
    throw new Error("Run changeset version before publishing: unapplied changesets remain");
  }

  const config = readJson(join(cwd, ".changeset", "config.json"));
  if (
    config.fixed?.length !== 1 ||
    JSON.stringify(config.fixed[0].toSorted()) !== JSON.stringify(publicPackages.toSorted())
  ) {
    throw new Error("Changesets must contain the exact public-package fixed group");
  }

  const versions = new Map();
  let cohortVersion;
  for (const name of publicPackages) {
    const packageJson = readJson(
      join(cwd, "packages", name.slice("@topik/".length), "package.json"),
    );
    if (packageJson.name !== name || packageJson.private === true) {
      throw new Error(`${name} must be a public package`);
    }
    if (!/^\d+\.\d+\.\d+-alpha\.\d+$/.test(packageJson.version)) {
      throw new Error(`${name} must have an alpha prerelease version`);
    }
    cohortVersion ??= packageJson.version;
    if (packageJson.version !== cohortVersion) {
      throw new Error("The public packages must use one alpha version");
    }
    versions.set(name, packageJson.version);
  }

  const astro = readJson(join(cwd, "packages", "astro", "package.json"));
  if (astro.name !== "@topik/astro" || astro.private !== true) {
    throw new Error("@topik/astro must remain private and outside the publish plan");
  }

  return versions;
}

/**
 * A release runs from a tag that names the packages' version, such as `v0.1.0-alpha.8`, or by
 * hand from `main`. This catches a tag that disagrees with the packages; the publish workflow
 * separately refuses a commit that is not on `main`, before it installs or builds anything.
 */
function validateReleaseRef(ref, versions) {
  const version = versions.values().next().value;
  if (ref.type === "tag" && ref.name === `v${version}`) return;
  if (ref.type === "branch" && ref.name === "main") return;
  throw new Error(
    `Publish from the tag v${version} or from main, not the ${ref.type ?? "unknown"} ${ref.name ?? ""}`.trim(),
  );
}

function validatePlan(plan, versions, packDirectory) {
  if (plan.version !== 1 || !Array.isArray(plan.plan)) {
    throw new Error("Invalid Changesets publish plan");
  }

  const names = new Set();
  const releases = [];
  for (const chunk of plan.plan) {
    if (!Array.isArray(chunk)) throw new Error("Invalid Changesets publish-plan chunk");
    for (const release of chunk) {
      if (
        release.kind !== "publish" ||
        !versions.has(release.name) ||
        release.version !== versions.get(release.name) ||
        release.access !== "public" ||
        names.has(release.name)
      ) {
        throw new Error(`Unexpected Changesets release: ${release.name}@${release.version}`);
      }
      names.add(release.name);

      let tarballPath;
      if (packDirectory !== undefined) {
        if (typeof release.tarball?.path !== "string") {
          throw new Error(`Packed release ${release.name} has no tarball path`);
        }
        tarballPath = resolve(packDirectory, release.tarball.path);
        const pathFromPackDirectory = relative(packDirectory, tarballPath);
        if (
          isAbsolute(pathFromPackDirectory) ||
          pathFromPackDirectory === ".." ||
          pathFromPackDirectory.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
          !tarballPath.endsWith(".tgz") ||
          // npm would run the scripts of a directory.
          !lstatSync(tarballPath, { throwIfNoEntry: false })?.isFile()
        ) {
          throw new Error(`Packed release ${release.name} has an invalid tarball path`);
        }
        validateTarball(tarballPath, release);
      }
      releases.push({ name: release.name, version: release.version, tarballPath });
    }
  }
  return releases;
}

/**
 * npm publishes the name and version inside the tarball, whatever the plan says, and follows its
 * `publishConfig`. It takes any top directory, so a second one could hold another manifest.
 */
function validateTarball(tarballPath, { name, version }) {
  const tar = (...args) =>
    execFileSync("tar", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = tar("-tzf", tarballPath).split("\n").filter(Boolean);
  const manifestPath = "package/package.json";
  if (
    files.every((file) => {
      const [top, ...path] = file.split("/");
      return top === "package" && !path.some((part) => ["", ".", ".."].includes(part));
    }) &&
    files.filter((file) => file === manifestPath).length === 1
  ) {
    const manifest = JSON.parse(tar("-xzOf", tarballPath, manifestPath));
    if (
      manifest.name === name &&
      manifest.version === version &&
      !manifest.private &&
      // npm prefers this to `--tag`.
      manifest.tag === undefined &&
      Object.keys(manifest.publishConfig ?? {}).every((key) => key === "access")
    )
      return;
  }
  throw new Error(`The tarball of ${name} does not contain ${name}@${version} alone`);
}

function releaseSignature(releases) {
  return JSON.stringify(releases.map(({ name, version }) => [name, version]));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function runCommand(command, args, options) {
  execFileSync(command, args, { ...options, stdio: "inherit" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, directory] = process.argv.slice(2);
  const action = { pack: packAlpha, publish: publishAlpha }[command];
  if (action === undefined || directory === undefined) {
    throw new Error("Usage: node tools/publish-alpha.mjs <pack|publish> <directory>");
  }
  action({
    packDirectory: resolve(directory),
    ref: { type: process.env.GITHUB_REF_TYPE, name: process.env.GITHUB_REF_NAME },
  });
}
