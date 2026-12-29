import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

/** Writes the licenses of every installed package whose code a bundle includes beside it. */
export function thirdPartyNotices() {
  return {
    name: "topik-third-party-notices",
    generateBundle(_options, bundle) {
      const packages = new Map();
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of output.moduleIds) {
          const found = installedPackage(id);
          if (found) packages.set(`${found.name}@${found.version}`, found);
        }
      }
      if (packages.size === 0) return;
      const notices = [...packages]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, { license, text }]) => `${key} (${license})\n\n${text}\n`);
      this.emitFile({
        type: "asset",
        fileName: NOTICES_FILE,
        source: `This package includes code from the packages below.\n\n${notices.join(`\n${"-".repeat(72)}\n\n`)}`,
      });
    },
  };
}

function installedPackage(id) {
  const path = id.replace(/^\0/, "").replace(/\?.*$/, "");
  if (!path.includes(`${sep}node_modules${sep}`)) return undefined;
  let directory = dirname(path);
  // A nested package.json without a name only sets the module type.
  for (let manifest; ; directory = dirname(directory)) {
    if (existsSync(join(directory, "package.json")))
      manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    if (manifest?.name && manifest.version) {
      const file = readdirSync(directory).find((name) => /^licen[cs]e(?:\.\w+)?$/i.test(name));
      if (!file) throw new Error(`${manifest.name} is bundled but has no license file`);
      return {
        name: manifest.name,
        version: manifest.version,
        license: manifest.license,
        text: readFileSync(join(directory, file), "utf8").trim(),
      };
    }
    if (dirname(directory) === directory) throw new Error(`No package contains ${path}`);
  }
}
