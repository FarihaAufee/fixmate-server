const dotenv = require("dotenv");

dotenv.config();

// USD remains the canonical currency for stored values and Stripe charges.
// USD_TO_BDT_RATE is a fixed display conversion setting, not a live exchange rate.
const DEFAULT_USD_TO_BDT_RATE = 120;
const BASE_CURRENCY = "USD";
const DISPLAY_CURRENCY = "BDT";
const STRIPE_CURRENCY = "usd";

function parseUsdToBdtRate(raw, fallback = DEFAULT_USD_TO_BDT_RATE) {
  if (raw === undefined || raw === null) return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function convertUsdToBdt(usdAmount, rate = parseUsdToBdtRate(process.env.USD_TO_BDT_RATE)) {
  if (!Number.isFinite(usdAmount) || !Number.isFinite(rate)) return 0;
  return Math.round(usdAmount * rate * 100) / 100;
}

const usdToBdtRate = parseUsdToBdtRate(process.env.USD_TO_BDT_RATE);

function getCurrencyConfig() {
  return {
    baseCurrency: BASE_CURRENCY,
    displayCurrency: DISPLAY_CURRENCY,
    stripeCurrency: STRIPE_CURRENCY,
    usdToBdtRate,
    rateDescription: "Configured display conversion rate, not a live exchange rate",
  };
}

module.exports = {
  DEFAULT_USD_TO_BDT_RATE,
  BASE_CURRENCY,
  DISPLAY_CURRENCY,
  STRIPE_CURRENCY,
  usdToBdtRate,
  parseUsdToBdtRate,
  convertUsdToBdt,
  getCurrencyConfig,
};
