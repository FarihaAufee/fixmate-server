const { getDbState } = require("../config/db");

function getHealth(_req, res) {
  const db = getDbState();
  const ok = db.code === 1;

  res.status(ok ? 200 : 503).json({
    ok,
    status: ok ? "healthy" : "degraded",
    service: "fixmate-server",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    db,
  });
}

module.exports = { getHealth };
