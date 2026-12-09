/**
 * Fractional ordering keys — TypeScript port of `internal/ordering/ordering.go`.
 *
 * Keys are base-62 fractional digit strings (`0-9A-Za-z`). Invariants: no trailing
 * `0`, and no key is a prefix of another within one sibling list. Byte-wise string
 * order then equals numeric order, which is what SQLite's BINARY collation uses.
 *
 * The frontend uses this to compute `orderKey` for optimistic inserts; the backend
 * accepts the client key only when it is canonical and really between the neighbours.
 * Test vectors are shared with the Go tests (`TestSharedVectorsWithFrontend`,
 * internal/ordering/ordering_test.go).
 */

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO = 0;
const MAX = 61;
const MID = 30; // 'U'

const DIGIT = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));
const at = (i: number): string => ALPHABET.charAt(i);

export const MAX_KEY_LEN = 12;

export function isValid(key: string): boolean {
  return key.length > 0 && !key.endsWith("0") && [...key].every((c) => DIGIT.has(c));
}

export function first(): string {
  return at(MID);
}

/** Smallest canonical key that sorts strictly after `a`. */
export function ceiling(a: string): string {
  for (let i = a.length - 1; i >= 0; i--) {
    const d = DIGIT.get(a.charAt(i));
    if (d === undefined) throw new Error(`invalid ordering key "${a}"`);
    if (d < MAX) return a.slice(0, i) + at(d + 1);
  }
  return a + at(MID);
}

/** Canonical key strictly between optional bounds (`null`/`undefined` = open end). */
export function between(a?: string | null, b?: string | null): string {
  if (a != null && !isValid(a)) throw new Error(`invalid ordering key "${a}"`);
  if (b != null && !isValid(b)) throw new Error(`invalid ordering key "${b}"`);
  if (a != null && b != null && a >= b) {
    throw new Error(`ordering bounds not increasing: "${a}" >= "${b}"`);
  }
  if (a == null && b == null) return first();
  if (b == null) return ceiling(a as string);
  const sa = a ?? "";
  const n = Math.max(sa.length, b.length);
  for (let i = 0; i < n; i++) {
    const da = DIGIT.get(sa.charAt(i)) ?? ZERO;
    const db = DIGIT.get(b.charAt(i)) ?? ZERO;
    if (da === db) continue;
    const prefix = b.slice(0, i);
    if (db - da > 1) return prefix + at((da + db) >> 1);
    // Adjacent digits: descend one level under `da`, just above `a`.
    const restA = sa.slice(i + 1);
    return prefix + at(da) + ceiling(restA);
  }
  throw new Error(`cannot place a key between "${a}" and "${b}"`);
}

/** `true` when `a < key < b` (open ends allowed). */
export function isBetween(key: string, a?: string | null, b?: string | null): boolean {
  return isValid(key) && (a == null || a < key) && (b == null || key < b);
}

/** Compare like SQLite BINARY collation. */
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
