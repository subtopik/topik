import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Wrong codes allowed before the code is replaced and pairing pauses. */
export const PAIRING_ATTEMPTS_PER_CODE = 5;
const LOCKOUT_BASE_MS = 1_000;
const LOCKOUT_MAX_MS = 60_000;
/** Quiet time after a lockout ends before pauses start again from {@link LOCKOUT_BASE_MS}. */
const LOCKOUT_RESET_MS = 15 * 60_000;
const CODE_DIGITS = 8;

export type PairingResult =
  | { status: "paired"; token: string }
  | { status: "invalid" }
  | { status: "locked"; retryAfterSeconds: number };

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Accept the code as printed (`1234-5678`) or typed without separators. */
function normalizeCode(value: string): string {
  return value.replace(/[\s-]/gu, "");
}

/** Show an 8-digit code in two groups, as the terminal prints it. */
export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Pairing for one dev server run. The terminal shows a one-time code; an editor exchanges it at
 * `POST /pair` for a session token that it sends with every later request. Codes and tokens
 * live only in memory, so a restart ends every session.
 *
 * Any local process can reach the server and forge an `Origin`, so guessing is bounded: after
 * {@link PAIRING_ATTEMPTS_PER_CODE} wrong codes the code is replaced and pairing pauses, the
 * pause doubling with each lockout up to a minute. After 15 minutes without a lockout, pauses
 * start again from one second. An unused code does not expire.
 */
export class Pairing {
  #code: string;
  #failures = 0;
  #lockouts = 0;
  #lockedUntil = 0;
  readonly #tokens = new Set<string>();
  readonly #now: () => number;
  readonly #onCodeChange: (code: string, reason: "paired" | "locked") => void;

  constructor(
    options: {
      now?: () => number;
      onCodeChange?: (code: string, reason: "paired" | "locked") => void;
    } = {},
  ) {
    this.#now = options.now ?? Date.now;
    this.#onCodeChange = options.onCodeChange ?? (() => undefined);
    this.#code = Pairing.#newCode();
  }

  static #newCode(): string {
    return String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
  }

  /** The current one-time code, as digits only. */
  get code(): string {
    return this.#code;
  }

  pair(submitted: unknown): PairingResult {
    const now = this.#now();
    if (now < this.#lockedUntil) {
      return { status: "locked", retryAfterSeconds: Math.ceil((this.#lockedUntil - now) / 1000) };
    }
    // Hash both sides so the comparison has equal lengths and takes the same time.
    const matches =
      typeof submitted === "string" &&
      timingSafeEqual(sha256(normalizeCode(submitted)), sha256(this.#code));
    if (!matches) {
      this.#failures += 1;
      if (this.#failures >= PAIRING_ATTEMPTS_PER_CODE) {
        this.#failures = 0;
        if (this.#lockouts > 0 && now - this.#lockedUntil >= LOCKOUT_RESET_MS) this.#lockouts = 0;
        this.#lockedUntil = now + Math.min(LOCKOUT_BASE_MS * 2 ** this.#lockouts, LOCKOUT_MAX_MS);
        this.#lockouts += 1;
        this.#replaceCode("locked");
      }
      return { status: "invalid" };
    }
    this.#failures = 0;
    const token = randomBytes(32).toString("base64url");
    this.#tokens.add(sha256(token).toString("hex"));
    this.#replaceCode("paired");
    return { status: "paired", token };
  }

  /** Whether a token was issued by this run. Only hashes are kept, so lookups leak nothing. */
  verify(token: string | undefined): boolean {
    return token !== undefined && this.#tokens.has(sha256(token).toString("hex"));
  }

  #replaceCode(reason: "paired" | "locked"): void {
    this.#code = Pairing.#newCode();
    this.#onCodeChange(this.#code, reason);
  }
}
