const test = require("node:test");
const assert = require("node:assert/strict");

const { toCents } = require("../utils/money");

test("toCents accepts positive amounts with at most two decimal places", () => {
  assert.equal(toCents(10), 1000);
  assert.equal(toCents(10.1), 1010);
  assert.equal(toCents(10.29), 1029);
  assert.equal(toCents(0.29), 29);
  assert.equal(toCents(123.45), 12345);
});

test("toCents rejects invalid, non-positive, and sub-cent amounts", () => {
  assert.equal(toCents(0), null);
  assert.equal(toCents(-1), null);
  assert.equal(toCents(Number.NaN), null);
  assert.equal(toCents(Number.POSITIVE_INFINITY), null);
  assert.equal(toCents("10.00"), null);
  assert.equal(toCents(10.999), null);
  assert.equal(toCents(1.005), null);
  assert.equal(toCents(0.30000000000000004), null);
});
