import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { packAlpha, publicPackages, publishAlpha } from "./publish-alpha.mjs";

const root = join(import.meta.dirname, "..");
const changeset = join(root, "node_modules", ".bin", "changeset");

describe("alpha publication retries", () => {
  test("Changesets distinguishes published, prior-alpha, and missing/E404 packages", () => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-publish-plan-"));
    try {
      const fakeBin = createFakePnpm(temporary);
      const planPath = join(temporary, "plan.json");
      execFileSync(changeset, ["publish-plan", "--output", planPath], {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          PUBLISHED_PACKAGE: publicPackages[0],
          PUBLISHED_VERSION: packageVersion(publicPackages[0]),
          PRIOR_VERSION: priorVersion(publicPackages[0]),
          MISSING_PACKAGE: publicPackages.at(-1),
        },
        stdio: "pipe",
      });

      const plannedReleases = readFilePlan(planPath);
      const plannedNames = plannedReleases.map((release) => release.name);
      expect(plannedNames).not.toContain(publicPackages[0]);
      expect(plannedNames.toSorted()).toEqual(publicPackages.slice(1).toSorted());
      expect(
        plannedReleases
          .filter((release) => release.name !== publicPackages.at(-1))
          .every((release) => release.tag === "latest"),
      ).toBe(true);
      expect(plannedReleases.find((release) => release.name === publicPackages.at(-1))?.tag).toBe(
        "alpha",
      );
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test("Changesets stops on an unexpected registry error", () => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-publish-plan-"));
    try {
      const fakeBin = createFakePnpm(temporary);
      const planPath = join(temporary, "plan.json");
      const result = spawnSync(changeset, ["publish-plan", "--output", planPath], {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${fakeBin}${delimiter}${process.env.PATH}`,
          REGISTRY_ERROR: "E429",
        },
        encoding: "utf8",
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr + result.stdout).toContain("E429");
      expect(() => readFileSync(planPath)).toThrow();
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test("publishes only tarballs selected by the Changesets plan", () => {
    // Publishing names each package it publishes; the test reads the commands instead.
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const temporary = mkdtempSync(join(tmpdir(), "topik-alpha-publish-"));
    const plannedNames = publicPackages.slice(1);
    const plan = createPlan(plannedNames);
    const packCalls = [];
    const publishCalls = [];
    try {
      const cwd = createPublishWorkspace(temporary);
      const packDirectory = join(temporary, "packed");
      packAlpha({
        cwd,
        packDirectory,
        temporaryDirectory: temporary,
        run(command, args) {
          packCalls.push([command, ...args]);
          if (args[2] === "publish-plan") {
            writeFileSync(option(args, "--output"), JSON.stringify(plan));
          } else if (args[2] === "pack") {
            writePackedPlan(option(args, "--out-dir"), plan);
          }
        },
      });
      expect(packCalls.map((call) => call.slice(0, 4))).toEqual([
        ["vp", "exec", "changeset", "publish-plan"],
        ["vp", "exec", "changeset", "pack"],
      ]);
      expect(log).not.toHaveBeenCalled();

      // Another job publishes, where the directory has another path.
      const downloaded = join(temporary, "downloaded");
      renameSync(packDirectory, downloaded);
      publishAlpha({
        cwd,
        packDirectory: downloaded,
        run: (command, args) => publishCalls.push([command, ...args]),
      });
      // The publishing job has no installed dependencies, so only npm may run there.
      expect(publishCalls.every((call) => call.slice(0, 2).join(" ") === "npm publish")).toBe(true);
      expect(publishCalls.every((call) => call[2].startsWith(downloaded))).toBe(true);
      expect(publishCalls.every((call) => call.includes("--ignore-scripts"))).toBe(true);
      expect(plan.plan.flat().every((release) => release.tag === "latest")).toBe(true);
      expect(publishCalls).toHaveLength(plannedNames.length);
      expect(publishCalls.every((call) => call.slice(-2).join(" ") === "--tag alpha")).toBe(true);
      expect(publishCalls.every((call) => !call.includes("latest"))).toBe(true);
      expect(publishCalls.some((call) => call.join(" ").includes("topik-remark-tags-"))).toBe(
        false,
      );
      expect(log).toHaveBeenCalledTimes(plannedNames.length);
    } finally {
      log.mockRestore();
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test.each([
    ["another version", (release) => (release.version = "9.9.9-alpha.9"), /Unexpected/u],
    ["an unknown package", (release) => (release.name = "@topik/astro"), /Unexpected/u],
    ["a tarball elsewhere", (release) => (release.tarball.path = "../x.tgz"), /invalid tarball/u],
    ["a missing tarball", (release) => (release.tarball.path = "x.tgz"), /invalid tarball/u],
    // npm runs the scripts of a directory, but not those of a tarball.
    ["a directory", (release) => (release.tarball.path = "directory.tgz"), /invalid tarball/u],
    ["a link", (release) => (release.tarball.path = "link.tgz"), /invalid tarball/u],
    ...[
      { name: "another version", files: { "package/package.json": { version: "9.9.9-alpha.9" } } },
      { name: "another name", files: { "package/package.json": { name: "@topik/other" } } },
      {
        name: "another registry",
        files: { "package/package.json": { publishConfig: { registry: "https://x" } } },
      },
      {
        name: "a second manifest",
        files: { "package/package.json": {}, "other/package.json": {} },
      },
      {
        name: "another spelling of the manifest path",
        files: { "package/package.json": {}, "package/./package.json": {} },
      },
      { name: "another dist-tag", files: { "package/package.json": { tag: "latest" } } },
      { name: "a private manifest", files: { "package/package.json": { private: true } } },
      { name: "no manifest", files: { "package/index.js": {} } },
    ].map(({ name, files }) => [
      `a tarball with ${name}`,
      (release, packDirectory) => {
        writeTarball(join(packDirectory, "changed.tgz"), release, files);
        release.tarball.path = "changed.tgz";
      },
      /does not contain/u,
    ]),
  ])("publishes nothing when the packed plan names %s", (_name, change, message) => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-packed-plan-"));
    try {
      const packDirectory = join(temporary, "packed");
      writePackedPlan(packDirectory, createPlan(publicPackages));
      const planPath = join(packDirectory, "publish-plan.json");
      const plan = JSON.parse(readFileSync(planPath, "utf8"));
      mkdirSync(join(packDirectory, "directory.tgz"));
      symlinkSync(join(packDirectory, "directory.tgz"), join(packDirectory, "link.tgz"));
      change(plan.plan[0].at(-1), packDirectory);
      writeFileSync(planPath, JSON.stringify(plan));
      writeFileSync(join(temporary, "x.tgz"), "not published");
      const calls = [];
      expect(() =>
        publishAlpha({
          cwd: createPublishWorkspace(temporary),
          packDirectory,
          run: (...args) => calls.push(args),
        }),
      ).toThrow(message);
      expect(calls).toEqual([]);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test("refuses unapplied changesets before contacting the registry or publishing", () => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-unversioned-publish-"));
    try {
      const cwd = createPublishWorkspace(temporary);
      writeFileSync(join(cwd, ".changeset", "pending.md"), '---\n"@topik/content": minor\n---\n');
      const calls = [];
      for (const action of [packAlpha, publishAlpha])
        expect(() =>
          action({
            cwd,
            packDirectory: join(temporary, "packed"),
            temporaryDirectory: temporary,
            run: (...args) => calls.push(args),
          }),
        ).toThrow(/unapplied changesets/);
      expect(calls).toEqual([]);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test.each([
    [{ type: "tag", name: "v0.0.0-alpha.0" }, false],
    [{ type: "branch", name: "feature" }, false],
    [{ type: "branch", name: "main" }, true],
  ])("checks the release ref %j before packing and publishing", (ref, accepted) => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-release-ref-"));
    try {
      const cwd = createPublishWorkspace(temporary);
      const calls = [];
      const run = (action) => () =>
        action({
          cwd,
          packDirectory: join(temporary, "packed"),
          temporaryDirectory: temporary,
          ref,
          run: (...args) => calls.push(args),
        });
      // The fake run writes no plan; getting past the ref check is what matters here.
      const message = accepted ? /ENOENT|no such file/u : /Publish from the tag v/u;
      expect(run(publishAlpha)).toThrow(message);
      expect(calls).toEqual([]);
      expect(run(packAlpha)).toThrow(message);
      expect(calls.length > 0).toBe(accepted);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test("accepts the tag that names the packages' version", () => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-release-tag-"));
    try {
      const cwd = createPublishWorkspace(temporary);
      const version = JSON.parse(
        readFileSync(join(cwd, "packages", "core", "package.json"), "utf8"),
      ).version;
      const calls = [];
      expect(() =>
        packAlpha({
          cwd,
          packDirectory: join(temporary, "packed"),
          temporaryDirectory: temporary,
          ref: { type: "tag", name: `v${version}` },
          run: (...args) => calls.push(args),
        }),
      ).toThrow(/ENOENT|no such file/u);
      expect(calls.length).toBeGreaterThan(0);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test("allows applied prerelease changesets and an already-published empty plan", () => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-versioned-publish-"));
    try {
      const cwd = createPublishWorkspace(temporary);
      writeFileSync(
        join(cwd, ".changeset", "applied.md"),
        '---\n"@topik/content": minor\n---\nExercise release versioning.\n',
      );
      execFileSync(
        process.execPath,
        [join(root, "node_modules", "@changesets", "cli", "bin.js"), "version"],
        {
          cwd,
          stdio: "pipe",
        },
      );
      expect(() => readFileSync(join(cwd, ".changeset", "applied.md"))).toThrow();
      expect(readFileSync(join(cwd, ".changeset", "pre", "applied.md"), "utf8")).toContain(
        "Exercise release versioning.",
      );
      const calls = [];
      const packDirectory = join(temporary, "packed");
      packAlpha({
        cwd,
        packDirectory,
        temporaryDirectory: temporary,
        run(command, args) {
          calls.push(command);
          if (args[2] === "publish-plan") {
            writeFileSync(option(args, "--output"), JSON.stringify(createPlan([])));
          } else if (args[2] === "pack") {
            writePackedPlan(option(args, "--out-dir"), createPlan([]));
          }
        },
      });
      publishAlpha({ cwd, packDirectory, run: (command) => calls.push(command) });
      expect(calls).toEqual(["vp", "vp"]);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  test("repository release notes can be versioned before alpha publication", () => {
    const temporary = mkdtempSync(join(tmpdir(), "topik-release-notes-"));
    try {
      const cwd = createPublishWorkspace(temporary);
      const isReleaseNote = (name) => name.endsWith(".md") && name !== "README.md";
      const pendingNotes = readdirSync(join(root, ".changeset")).filter(isReleaseNote);
      const notesDirectory =
        pendingNotes.length > 0 ? join(root, ".changeset") : join(root, ".changeset", "pre");
      const notes = readdirSync(notesDirectory).filter(isReleaseNote);
      expect(notes.length).toBeGreaterThan(0);
      for (const name of notes) {
        writeFileSync(join(cwd, ".changeset", name), readFileSync(join(notesDirectory, name)));
      }
      execFileSync(
        process.execPath,
        [join(root, "node_modules", "@changesets", "cli", "bin.js"), "version"],
        { cwd, stdio: "pipe" },
      );
      expect(
        readdirSync(join(cwd, ".changeset")).filter(
          (name) => name.endsWith(".md") && name !== "README.md",
        ),
      ).toEqual([]);

      const calls = [];
      const packDirectory = join(temporary, "packed");
      packAlpha({
        cwd,
        packDirectory,
        temporaryDirectory: temporary,
        run(command, args) {
          calls.push(command);
          if (args[2] === "publish-plan") {
            writeFileSync(option(args, "--output"), JSON.stringify(createPlan([])));
          } else if (args[2] === "pack") {
            writePackedPlan(option(args, "--out-dir"), createPlan([]));
          }
        },
      });
      publishAlpha({ cwd, packDirectory, run: (command) => calls.push(command) });
      expect(calls).toEqual(["vp", "vp"]);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
});

function createPublishWorkspace(temporary) {
  const cwd = join(temporary, "workspace");
  mkdirSync(join(cwd, ".changeset"), { recursive: true });
  for (const name of ["package.json", "pnpm-workspace.yaml"]) {
    writeFileSync(join(cwd, name), readFileSync(join(root, name)));
  }
  writeFileSync(join(cwd, ".changeset", "pre.json"), JSON.stringify({ mode: "pre", tag: "alpha" }));
  writeFileSync(
    join(cwd, ".changeset", "config.json"),
    readFileSync(join(root, ".changeset", "config.json")),
  );
  writeFileSync(join(cwd, ".changeset", "README.md"), "Release instructions.\n");
  for (const name of [...publicPackages, "@topik/astro"]) {
    const directory = join("packages", name.slice("@topik/".length));
    mkdirSync(join(cwd, directory), { recursive: true });
    writeFileSync(
      join(cwd, directory, "package.json"),
      readFileSync(join(root, directory, "package.json")),
    );
  }
  return cwd;
}

function createFakePnpm(temporary) {
  const fakeBin = join(temporary, "bin");
  const pnpm = join(fakeBin, "pnpm");
  mkdirSync(fakeBin);
  writeFileSync(
    pnpm,
    `#!/usr/bin/env node
const target = process.argv[3];
if (process.argv[2] !== "info") process.exit(64);
if (process.env.REGISTRY_ERROR) {
  console.log(JSON.stringify({ error: { code: process.env.REGISTRY_ERROR, message: "simulated registry response" } }));
  process.exit(1);
}
if (target === process.env.MISSING_PACKAGE) {
  console.log(JSON.stringify({ error: { code: "E404", message: "simulated registry response" } }));
  process.exit(1);
}
const versions = [process.env.PRIOR_VERSION];
if (target === process.env.PUBLISHED_PACKAGE) versions.push(process.env.PUBLISHED_VERSION);
console.log(JSON.stringify({ versions, "dist-tags": { alpha: versions.at(-1), latest: process.env.PRIOR_VERSION } }));
`,
  );
  chmodSync(pnpm, 0o755);
  return fakeBin;
}

function createPlan(names) {
  return {
    version: 1,
    plan: [
      names.map((name) => ({
        kind: "publish",
        name,
        version: packageVersion(name),
        access: "public",
        tag: "latest",
      })),
    ],
  };
}

function writePackedPlan(packDirectory, plan) {
  mkdirSync(join(packDirectory, "packages"), { recursive: true });
  const packedPlan = structuredClone(plan);
  for (const release of packedPlan.plan.flat()) {
    const filename = `${release.name.slice(1).replace("/", "-")}-${release.version}.tgz`;
    release.tarball = { path: `packages/${filename}`, integrity: "sha256-test" };
    writeTarball(join(packDirectory, release.tarball.path), release, {
      "package/package.json": {},
    });
  }
  writeFileSync(join(packDirectory, "publish-plan.json"), JSON.stringify(packedPlan));
}

/** A tarball of JSON files, each with the release's name and version unless it sets others. */
function writeTarball(path, { name, version }, files) {
  const directory = mkdtempSync(join(tmpdir(), "topik-tarball-"));
  try {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(directory, dirname(file)), { recursive: true });
      writeFileSync(join(directory, file), JSON.stringify({ name, version, ...content }));
    }
    execFileSync("tar", ["-czf", path, "-C", directory, ...Object.keys(files)]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function readFilePlan(path) {
  return JSON.parse(readFileSync(path, "utf8")).plan.flat();
}

function packageVersion(name) {
  return JSON.parse(
    readFileSync(join(root, "packages", name.slice("@topik/".length), "package.json"), "utf8"),
  ).version;
}

function priorVersion(name) {
  return packageVersion(name).replace(/\d+$/, (number) => String(Number(number) - 1));
}

function option(args, name) {
  return args[args.indexOf(name) + 1];
}
