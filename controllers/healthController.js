const { getDbState } = require("../config/db");
const { getMissingEnvVars, getStripeConfigStatus } = require("../config/env");

function getStripeHealth() {
  const { configured, missing } = getStripeConfigStatus();
  return { configured, missing: configured ? undefined : missing };
}

function getEnvHealth() {
  const missing = getMissingEnvVars();
  return {
    configured: missing.length === 0,
    missing: missing.length > 0 ? missing : undefined,
  };
}

function buildHealthPayload() {
  const db = getDbState();
  return {
    ok: db.code === 1,
    status: db.code === 1 ? "healthy" : "degraded",
    service: "fixmate-server",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    env: getEnvHealth(),
    db,
    stripe: getStripeHealth(),
  };
}

function getHealth(_req, res) {
  const payload = buildHealthPayload();
  res.status(payload.ok ? 200 : 503).json(payload);
}

function getHealthFailure(res, error) {
  const payload = buildHealthPayload();
  res.status(503).json({
    ...payload,
    ok: false,
    status: "degraded",
    startup: {
      ok: false,
      stage: error?.stage || "unknown",
    },
  });
}

module.exports = { getHealth, getHealthFailure };
