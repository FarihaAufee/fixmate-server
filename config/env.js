const dotenv = require("dotenv");
const { getCurrencyConfig } = require("./currency");

dotenv.config();

const DEFAULT_PORT = 5000;

const requiredEnvVars = [
  "MONGODB_URI",
  "CLIENT_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_BASE_URL",
  "BETTER_AUTH_TRUSTED_ORIGINS",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
];

function getMissingEnvVars() {
  return requiredEnvVars.filter((name) => {
    const value = process.env[name];
    return typeof value !== "string" || value.trim() === "";
  });
}

function getStripeConfigStatus(envSource = process.env) {
  const missing = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"].filter((name) => {
    const value = envSource[name];
    return typeof value !== "string" || value.trim() === "";
  });
  return { configured: missing.length === 0, missing };
}

function parseCsv(value) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePort(value) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return DEFAULT_PORT;
  }
  return Number(value);
}

function parseOptionalString(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function validateEnv() {
  const missing = getMissingEnvVars();
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

  const port = parsePort(process.env.PORT);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("PORT must be a valid positive integer");
  }

  if (process.env.USD_TO_BDT_RATE !== undefined) {
    const rate = Number(String(process.env.USD_TO_BDT_RATE).trim());
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error("USD_TO_BDT_RATE must be a positive number");
    }
  }

  const trustedOrigins = parseCsv(process.env.BETTER_AUTH_TRUSTED_ORIGINS);
  if (trustedOrigins.length === 0) {
    throw new Error("BETTER_AUTH_TRUSTED_ORIGINS must include at least one origin");
  }

  return {
    nodeEnv: process.env.NODE_ENV || "development",
    port,
    mongodbUri: process.env.MONGODB_URI.trim(),
    clientUrl: process.env.CLIENT_URL.trim(),
    betterAuthSecret: process.env.BETTER_AUTH_SECRET.trim(),
    betterAuthBaseUrl: process.env.BETTER_AUTH_BASE_URL.trim(),
    betterAuthTrustedOrigins: trustedOrigins,
    googleClientId: parseOptionalString(process.env.GOOGLE_CLIENT_ID),
    googleClientSecret: parseOptionalString(process.env.GOOGLE_CLIENT_SECRET),
    usdToBdtRate: getCurrencyConfig().usdToBdtRate,
  };
}

const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: parsePort(process.env.PORT),
  mongodbUri: process.env.MONGODB_URI,
  clientUrl: process.env.CLIENT_URL,
  betterAuthSecret: process.env.BETTER_AUTH_SECRET,
  betterAuthBaseUrl: process.env.BETTER_AUTH_BASE_URL,
  betterAuthTrustedOrigins: parseCsv(process.env.BETTER_AUTH_TRUSTED_ORIGINS || ""),
  googleClientId: parseOptionalString(process.env.GOOGLE_CLIENT_ID),
  googleClientSecret: parseOptionalString(process.env.GOOGLE_CLIENT_SECRET),
  usdToBdtRate: getCurrencyConfig().usdToBdtRate,
};

module.exports = { env, validateEnv, getMissingEnvVars, getStripeConfigStatus };
