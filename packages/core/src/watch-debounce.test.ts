import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { CompileResult } from "./compile/shared";
import { watch } from "./watch";

const control = vi.hoisted(() => ({ compile: vi.fn(), fs: undefined as unknown }));
vi.mock("./compile", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  compile: control.compile,
}));
vi.mock("chokidar", () => ({
  watch() {
    const events = Object.assign(new EventEmitter(), { close: async () => {} });
    control.fs = events;
    queueMicrotask(() => events.emit("ready"));
    return events;
  },
}));

const result: CompileResult = {
  resources: [],
  diagnostics: [],
  references: [],
  payloads: [],
} as never;
/** The compilations started so far; each runs until its entry is called. */
let finish: (() => void)[];
beforeEach(() => {
  vi.useFakeTimers();
  finish = [];
  control.compile.mockReset();
  control.compile.mockImplementation(
    () => new Promise((resolve) => finish.push(() => resolve(result))),
  );
});
afterEach(() => {
  vi.useRealTimers();
});
const edit = () => (control.fs as EventEmitter).emit("change", "intro.md");
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function start() {
  const starting = watch({ dir: "project", debounceMs: 100 });
  await advance(0);
  expect(finish).toHaveLength(1);
  return starting;
}
async function ready() {
  const starting = start();
  await advance(0);
  finish[0]!();
  return starting;
}

test("an edit during a compilation waits for the quiet period", async () => {
  const watcher = await ready();
  edit();
  await advance(100);
  expect(finish).toHaveLength(2);
  edit();
  await advance(60);
  finish[1]!();
  // Each further edit starts the period again.
  await advance(30);
  edit();
  await advance(99);
  expect(finish).toHaveLength(2);
  expect(watcher.state).toMatchObject({ status: "compiling", generation: 1 });
  await advance(1);
  expect(finish).toHaveLength(3);
  finish[2]!();
  await advance(1000);
  expect(watcher.state).toMatchObject({ status: "ready", generation: 2 });
  expect(finish).toHaveLength(3);
  await watcher.close();
});

test("a quiet period that ended during the compilation adds no delay", async () => {
  const watcher = await ready();
  edit();
  await advance(100);
  edit();
  await advance(500);
  expect(finish).toHaveLength(2);
  finish[1]!();
  await advance(0);
  expect(finish).toHaveLength(3);
  finish[2]!();
  await advance(1000);
  expect(finish).toHaveLength(3);
  await watcher.close();
});

test("an endless stream of edits cannot hold back the first result", async () => {
  const starting = start();
  await advance(0);
  const stream = setInterval(edit, 50);
  await advance(60);
  finish[0]!();
  await advance(999);
  expect(finish).toHaveLength(1);
  await advance(1);
  expect(finish).toHaveLength(2);
  finish[1]!();
  const watcher = await starting;
  expect(watcher.state).toMatchObject({ status: "ready", generation: 1 });
  clearInterval(stream);
  await advance(1000);
  await watcher.close();
});

test.each([51, 120])("edits every %i ms cannot hold back the first result", async (interval) => {
  control.compile.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(result), 50)),
  );
  let started = false;
  const starting = watch({ dir: "project", debounceMs: 100 });
  void starting.then(() => (started = true));
  await advance(0);
  // Every retry that waits is invalidated, so only an immediate one can finish.
  const stream = setInterval(edit, interval);
  edit();
  await advance(6000);
  clearInterval(stream);
  expect(started).toBe(true);
  await advance(1000);
  await (await starting).close();
});

test("a slow compilation does not use up the wait for later edits", async () => {
  const watcher = await ready();
  edit();
  await advance(100);
  edit();
  finish[1]!();
  await advance(100);
  expect(finish).toHaveLength(3);
  await advance(5000);
  edit();
  finish[2]!();
  await advance(99);
  expect(finish).toHaveLength(3);
  await advance(1);
  expect(finish).toHaveLength(4);
  finish[3]!();
  await advance(0);
  expect(watcher.state).toMatchObject({ status: "ready", generation: 2 });
  await watcher.close();
});

test.each(["close", "watch failure"])("%s ends the wait without compiling", async (end) => {
  const watcher = await ready();
  edit();
  await advance(100);
  edit();
  finish[1]!();
  await advance(10);
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  if (end === "watch failure") (control.fs as EventEmitter).emit("error", new Error("lost"));
  else void watcher.close();
  await advance(0);
  expect(vi.getTimerCount()).toBe(0);
  await watcher.close();
  await advance(5000);
  expect(finish).toHaveLength(2);
  expect(watcher.state.status).toBe(end === "close" ? "compiling" : "error");
});

test("aborting while the first result waits resolves with a closed watcher", async () => {
  const abort = new AbortController();
  const starting = watch({ dir: "project", signal: abort.signal, debounceMs: 100 });
  await advance(0);
  edit();
  finish[0]!();
  await advance(10);
  abort.abort();
  expect((await starting).state.generation).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  expect(finish).toHaveLength(1);
});
