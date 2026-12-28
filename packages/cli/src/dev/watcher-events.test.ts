import { mkdtemp, rm } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PreviewState, WatchOptions } from "@topik/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { PORTABLE_READS_NOTICE } from "../file-safety";

type PreviewStateListener = (state: PreviewState) => void;

/** A watcher whose states and errors the test chooses. */
const fake = vi.hoisted(() => ({
  state: undefined as PreviewState | undefined,
  initialErrors: [] as Error[],
  listeners: new Set<PreviewStateListener>(),
}));

vi.mock("@topik/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@topik/core")>()),
  watch: async (options: WatchOptions) => {
    for (const error of fake.initialErrors) options.onError?.(error);
    const watcher = {
      payloads: new Map(),
      get state() {
        return fake.state;
      },
      on: (_event: string, listener: PreviewStateListener) => fake.listeners.add(listener),
      off: (_event: string, listener: PreviewStateListener) => fake.listeners.delete(listener),
      close: async () => undefined,
    };
    return watcher;
  },
}));

const { startDevServer } = await import("./index");
type StartedDevServer = Awaited<ReturnType<typeof startDevServer>>;

function state(sequence: number, overrides: Partial<PreviewState> = {}): PreviewState {
  return {
    protocol: "topik-preview/3",
    sessionId: "session",
    sequence,
    generation: null,
    status: "compiling",
    diagnostics: [],
    resources: [],
    payloads: [],
    ...overrides,
  } as PreviewState;
}

function publish(next: PreviewState): void {
  fake.state = next;
  for (const listener of fake.listeners) listener(next);
}

describe("dev server and its watcher", () => {
  let dir: string;
  let running: StartedDevServer | undefined;
  let socket: Socket | undefined;
  let errors: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "topik-dev-events-"));
    fake.state = state(1);
    errors = [];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation((...values) => {
      const line = values.map(String).join(" ");
      if (line !== PORTABLE_READS_NOTICE) errors.push(line);
    });
  });

  afterEach(async () => {
    socket?.destroy();
    socket = undefined;
    await running?.close();
    running = undefined;
    fake.initialErrors = [];
    fake.listeners.clear();
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  /** Request `/events` on a socket that reads nothing until it is resumed. */
  async function connectPaused(): Promise<Socket> {
    running = await startDevServer({ dir, port: 0 });
    const paired = running.pairing.pair(running.pairing.code);
    if (paired.status !== "paired") throw new Error("Pairing failed");
    const listening = fake.listeners.size;
    socket = connect(running.port, "127.0.0.1");
    socket.on("error", () => undefined);
    socket.pause();
    socket.write(
      `GET /events?token=${paired.token} HTTP/1.1\r\nHost: 127.0.0.1:${running.port}\r\n\r\n`,
    );
    await vi.waitFor(() => expect(fake.listeners.size).toBe(listening + 1));
    return socket;
  }

  // Larger than the kernel's socket buffers on Linux and macOS. Windows accepts one write of any
  // size, so there a second or third state can also be on its way before the client reads.
  const sessionId = "x".repeat(8 * 1024 * 1024);
  const large = (sequence: number) => state(sequence, { sessionId });

  test("sends a slow client the newest state once it reads again", async () => {
    fake.state = large(1);
    const client = await connectPaused();
    for (let sequence = 2; sequence <= 20; sequence++) publish(large(sequence));
    // The client stays paused across event loop turns, so these states are held back too.
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (let sequence = 21; sequence <= 40; sequence++) publish(large(sequence));

    const chunks: Buffer[] = [];
    let tail = "";
    client.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      tail = (tail + chunk.toString("latin1")).slice(-1024);
    });
    client.resume();
    await vi.waitFor(() => expect(tail).toContain('"sequence":40,'), { timeout: 10_000 });
    // A client that keeps up gets each state again.
    publish(state(41));
    await vi.waitFor(() => expect(tail).toContain('"sequence":41,'));
    publish(state(42));
    await vi.waitFor(() => expect(tail).toContain('"sequence":42,'));

    const received = Buffer.concat(chunks).toString("latin1");
    const sequences = [...received.matchAll(/"sequence":(\d+),/gu)].map((match) =>
      Number(match[1]),
    );
    expect(received.match(/event: preview-state\n/gu)).toHaveLength(sequences.length);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(sequences[0]).toBe(1);
    expect(sequences.slice(-3)).toEqual([40, 41, 42]);
    // One state in progress and the newest one, at most twice more for the two bursts above.
    expect(sequences.length).toBeLessThanOrEqual(7);
  });

  test("stops listening when a slow client disconnects with a state waiting", async () => {
    fake.state = large(1);
    const client = await connectPaused();
    const listening = fake.listeners.size;
    publish(state(2));

    client.destroy();
    await vi.waitFor(() => expect(fake.listeners.size).toBe(listening - 1));
    publish(state(3));

    const health = await fetch(`http://127.0.0.1:${running!.port}/health`);
    expect(health.status).toBe(200);
  });

  test("says to restart, once, when watching fails during the initial compile", async () => {
    const message = "Source watching failed. Restart the preview to resume updates.";
    const failed: Partial<PreviewState> = {
      status: "error",
      diagnostics: [{ id: "watch-failed", message, severity: "error" }],
    };
    fake.state = state(2, failed);
    const failure = new Error(`ENOSPC: no space left on device, watch '${dir}'`);
    fake.initialErrors = [failure, failure];

    running = await startDevServer({ dir, port: 0 });
    publish(state(3, failed));

    expect(errors).toEqual([message]);
  });

  test("prints another initial failure as a compile error without its text", async () => {
    fake.state = state(2, { status: "error" });
    fake.initialErrors = [new Error(`EIO: i/o error, read '${dir}'`)];

    running = await startDevServer({ dir, port: 0 });

    expect(errors).toEqual(["Compile error: Topik command failed."]);
  });
});
