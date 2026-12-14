const { getDbState } = require("../config/db");
const { getStripeConfigStatus } = require("../config/env");

function getStripeHealth() {
  const { configured, missing } = getStripeConfigStatus();
  return { configured, missing: configured ? undefined : missing };
}

function getHealth(_req, res) {
  const db = getDbState();
  const stripe = getStripeHealth();
  const ok = db.code === 1;

  res.status(ok ? 200 : 503).json({
    ok,
    status: ok ? "healthy" : "degraded",
    service: "fixmate-server",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    db,
    stripe,
  });
}

module.exports = { getHealth };
