const { getCurrencyConfig } = require("../config/currency");

function getCurrency(_req, res) {
  res.json({ ok: true, data: getCurrencyConfig() });
}

module.exports = { getCurrency };
