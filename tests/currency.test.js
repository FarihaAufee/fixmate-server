const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  DEFAULT_USD_TO_BDT_RATE,
  usdToBdtRate,
  parseUsdToBdtRate,
  convertUsdToBdt,
  getCurrencyConfig,
} = require("../config/currency");
const { getCurrency } = require("../controllers/configController");

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("default USD to BDT display rate is 120", () => {
  assert.equal(DEFAULT_USD_TO_BDT_RATE, 120);
  assert.equal(parseUsdToBdtRate(undefined), 120);
  assert.equal(parseUsdToBdtRate(""), 120);
  assert.equal(parseUsdToBdtRate("0"), 120);
  assert.equal(parseUsdToBdtRate("-10"), 120);
  assert.equal(parseUsdToBdtRate("not-a-number"), 120);
});

test("configured rate overrides the default", () => {
  assert.equal(parseUsdToBdtRate("135"), 135);
  assert.equal(parseUsdToBdtRate(" 99.5 "), 99.5);
});

test("conversion keeps USD canonical and returns a BDT display value", () => {
  const canonicalUsd = 40;
  assert.equal(convertUsdToBdt(canonicalUsd, 120), 4800);
  assert.equal(convertUsdToBdt(canonicalUsd, 100), 4000);
  assert.equal(convertUsdToBdt(12.5, 120), 1500);
  assert.equal(convertUsdToBdt(Number.NaN, 120), 0);
  assert.equal(canonicalUsd, 40);
});

test("currency config exposes the shared rate safely", () => {
  const config = getCurrencyConfig();
  assert.equal(config.baseCurrency, "USD");
  assert.equal(config.displayCurrency, "BDT");
  assert.equal(config.stripeCurrency, "usd");
  assert.ok(config.usdToBdtRate > 0);
  assert.equal(typeof config.rateDescription, "string");

  if (!process.env.USD_TO_BDT_RATE) {
    assert.equal(usdToBdtRate, 120);
    assert.equal(config.usdToBdtRate, 120);
  }
});

test("config controller returns the currency configuration", () => {
  const res = createRes();
  getCurrency({}, res);

  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.baseCurrency, "USD");
  assert.equal(res.body.data.displayCurrency, "BDT");
  assert.equal(res.body.data.stripeCurrency, "usd");
  assert.ok(res.body.data.usdToBdtRate > 0);
});

test("Stripe checkout and webhook remain USD and use canonical amounts", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "controllers", "paymentController.js"),
    "utf8"
  );

  assert.match(source, /const CURRENCY = "usd"/);
  assert.match(source, /const amountCents = toCents\(booking\.finalAmount\)/);
  assert.match(source, /const expectedAmount = toCents\(booking\.finalAmount\)/);
  assert.match(source, /unit_amount: amountCents/);
  assert.match(source, /currency: CURRENCY/);
  assert.match(
    source,
    /String\(session\.currency \|\| ""\)\.toLowerCase\(\) !== CURRENCY/
  );
  assert.match(source, /amount: booking\.finalAmount/);
  assert.doesNotMatch(source, /usdToBdt|USD_TO_BDT|displayCurrency/i);
});

test("admin revenue statistics remain in USD", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "controllers", "adminController.js"),
    "utf8"
  );

  assert.match(source, /totalRevenue/);
  assert.match(source, /currency: "usd"/);
  assert.doesNotMatch(source, /usdToBdt|USD_TO_BDT|displayCurrency/i);
});
