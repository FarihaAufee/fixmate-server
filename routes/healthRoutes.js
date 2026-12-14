const express = require("express");
const { ensureReady } = require("../config/bootstrap");
const { getHealth, getHealthFailure } = require("../controllers/healthController");

const router = express.Router();

router.get("/health", async (req, res) => {
  try {
    await ensureReady();
    return getHealth(req, res);
  } catch (error) {
    return getHealthFailure(res, error);
  }
});

module.exports = router;
