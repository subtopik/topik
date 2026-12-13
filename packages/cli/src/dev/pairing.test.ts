import { describe, expect, test, vi } from "vite-plus/test";
import { formatPairingCode, Pairing, PAIRING_ATTEMPTS_PER_CODE } from "./pairing";

describe("Pairing", () => {
  test("issues an 8-digit code and a fresh one after each pairing", () => {
    const onCodeChange = vi.fn();
    const pairing = new Pairing({ onCodeChange });
    const first = pairing.code;
    expect(first).toMatch(/^\d{8}$/u);

    const result = pairing.pair(formatPairingCode(first));
    expect(result.status).toBe("paired");
    expect(pairing.code).not.toBe(first);
    expect(onCodeChange).toHaveBeenCalledWith(pairing.code, "paired");
    expect(pairing.pair(first)).toEqual({ status: "invalid" });
  });

  test("verifies only tokens it issued", () => {
    const pairing = new Pairing();
    const result = pairing.pair(pairing.code);
    if (result.status !== "paired") throw new Error("expected a pairing");
    expect(pairing.verify(result.token)).toBe(true);
    expect(pairing.verify(undefined)).toBe(false);
    expect(pairing.verify(`${result.token}x`)).toBe(false);
    expect(new Pairing().verify(result.token)).toBe(false);
  });

  test("locks out with a growing pause that survives the new code", () => {
    let now = 1_000_000;
    const onCodeChange = vi.fn();
    const pairing = new Pairing({ now: () => now, onCodeChange });
    const fail = () => {
      for (let i = 0; i < PAIRING_ATTEMPTS_PER_CODE; i++) {
        expect(pairing.pair("not the code")).toEqual({ status: "invalid" });
      }
    };

    fail();
    expect(onCodeChange).toHaveBeenLastCalledWith(pairing.code, "locked");
    expect(pairing.pair(pairing.code)).toEqual({ status: "locked", retryAfterSeconds: 1 });
    now += 1_000;
    fail();
    expect(pairing.pair(pairing.code)).toEqual({ status: "locked", retryAfterSeconds: 2 });
    now += 2_000;
    for (let i = 0; i < 10; i++) {
      fail();
      now += 60_000;
    }
    fail();
    expect(pairing.pair(pairing.code)).toEqual({ status: "locked", retryAfterSeconds: 60 });
    now += 60_000;
    expect(pairing.pair(pairing.code).status).toBe("paired");
  });

  test("starts pauses from one second again after 15 quiet minutes", () => {
    let now = 1_000_000;
    const pairing = new Pairing({ now: () => now });
    const lockOut = () => {
      for (let i = 0; i < PAIRING_ATTEMPTS_PER_CODE; i++) pairing.pair("not the code");
      const result = pairing.pair(pairing.code);
      if (result.status !== "locked") throw new Error("expected a lockout");
      now += result.retryAfterSeconds * 1000;
      return result.retryAfterSeconds;
    };

    expect([lockOut(), lockOut(), lockOut()]).toEqual([1, 2, 4]);
    // Shorter quiet time keeps the growing pause.
    now += 15 * 60_000 - 1;
    expect(lockOut()).toBe(8);
    now += 15 * 60_000;
    expect(lockOut()).toBe(1);
  });

  test("rejects codes that are not strings", () => {
    const pairing = new Pairing();
    expect(pairing.pair(Number(pairing.code))).toEqual({ status: "invalid" });
    expect(pairing.pair(undefined)).toEqual({ status: "invalid" });
  });
});
