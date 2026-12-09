import assert from "node:assert/strict";
import { test } from "node:test";
import { between, ceiling, isBetween, isValid } from "./ordering.ts";

test("shared vectors with internal/ordering/ordering_test.go", () => {
  assert.equal(between(), "U");
  assert.equal(between("U"), "V");
  assert.equal(between(null, "U"), "F");
  assert.equal(between("U", "V"), "UU");
  assert.equal(between("UU", "V"), "UV");
  assert.equal(between("U", "UU"), "UF");
  assert.equal(between("y"), "z");
  assert.equal(between("z"), "zU");
  assert.equal(between("A", "B1"), "AU");
  assert.equal(between("A1", "B"), "A2");
  assert.equal(between("Am", "B5"), "An");
  assert.equal(between("Az", "B"), "AzU");
});

test("ceiling is the smallest key after", () => {
  assert.equal(ceiling("U"), "V");
  assert.equal(ceiling("Uy"), "Uz");
  assert.equal(ceiling("Uz"), "V");
  assert.equal(ceiling("z"), "zU");
  assert.equal(ceiling(""), "U");
});

test("insertion keeps order (random)", () => {
  const keys = [between()];
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  for (let n = 0; n < 3000; n++) {
    const pos = rnd() % (keys.length + 1);
    const a = pos === 0 ? null : (keys[pos - 1] as string);
    const b = pos === keys.length ? null : (keys[pos] as string);
    const k = between(a, b);
    assert.ok(isValid(k));
    assert.ok(isBetween(k, a, b));
    keys.splice(pos, 0, k);
  }
  const sorted = [...keys].sort();
  assert.deepEqual(sorted, keys);
  assert.equal(new Set(keys).size, keys.length);
});

test("rejects bad input", () => {
  assert.throws(() => between("B", "A"));
  assert.throws(() => between("A", "A"));
  assert.throws(() => between("A0"));
  assert.throws(() => between(null, ""));
  assert.equal(isValid("U0"), false);
  assert.equal(isValid(""), false);
  assert.equal(isValid("U*"), false);
});
