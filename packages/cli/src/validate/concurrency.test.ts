import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { loadLocatedResources } from "./index";

const reads = vi.hoisted(() => ({ active: 0, peak: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      reads.peak = Math.max(reads.peak, ++reads.active);
      try {
        return await actual.readFile(...args);
      } finally {
        reads.active--;
      }
    },
  };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "topik-cli-validate-concurrency-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("bounds open files in a large directory and keeps file order", async () => {
  const files = Array.from({ length: 200 }, (_, index) => `${String(index).padStart(3, "0")}.json`);
  const broken = new Set(["007.json", "150.json"]);
  for (const file of files) {
    // Uneven sizes let later reads finish before earlier ones.
    const padding = " ".repeat(file.endsWith("0.json") ? 200_000 : 0);
    await writeFile(join(dir, file), broken.has(file) ? "{" : JSON.stringify({ file }) + padding);
  }

  const { resources, unreadable } = await loadLocatedResources(dir);

  expect(reads.peak).toBeGreaterThan(1);
  expect(reads.peak).toBeLessThanOrEqual(32);
  expect(resources).toEqual(
    files.filter((file) => !broken.has(file)).map((file) => ({ file, resource: { file } })),
  );
  expect(unreadable.map(({ file }) => file)).toEqual([...broken]);
});
