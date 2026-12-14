const test = require("node:test");
const assert = require("node:assert/strict");

const { getMissingEnvVars, getStripeConfigStatus, validateEnv } = require("../config/env");

function withEnv(patch, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("getStripeConfigStatus reports missing Stripe secrets without exposing values", () => {
  withEnv({ STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: undefined }, () => {
    const status = getStripeConfigStatus();
    assert.deepEqual(status, {
      configured: false,
      missing: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    });
  });
});

test("getMissingEnvVars includes Stripe secrets", () => {
  withEnv(
    {
      MONGODB_URI: "mongodb://x",
      CLIENT_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "secret",
      BETTER_AUTH_BASE_URL: "http://localhost:5000",
      BETTER_AUTH_TRUSTED_ORIGINS: "http://localhost:3000",
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "whsec_test",
    },
    () => {
      const missing = getMissingEnvVars();
      assert.ok(missing.includes("STRIPE_SECRET_KEY"));
      assert.ok(!missing.includes("STRIPE_WEBHOOK_SECRET"));
    }
  );
});

test("validateEnv fails clearly when Stripe secrets are missing", () => {
  withEnv(
    {
      MONGODB_URI: "mongodb://x",
      CLIENT_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "secret",
      BETTER_AUTH_BASE_URL: "http://localhost:5000",
      BETTER_AUTH_TRUSTED_ORIGINS: "http://localhost:3000",
      STRIPE_SECRET_KEY: "sk_test_123",
      STRIPE_WEBHOOK_SECRET: " ",
      USD_TO_BDT_RATE: "120",
      PORT: "5000",
    },
    () => {
      assert.throws(
        () => validateEnv(),
        /Missing required environment variables: .*STRIPE_WEBHOOK_SECRET/
      );
    }
  );
});
