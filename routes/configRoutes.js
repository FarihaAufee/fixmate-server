const express = require("express");
const { getCurrency } = require("../controllers/configController");
const {
  getPlatformStats,
  listPublicTestimonials,
} = require("../controllers/publicController");

const router = express.Router();

router.get("/currency", getCurrency);
router.get("/stats", getPlatformStats);
router.get("/testimonials", listPublicTestimonials);

module.exports = router;
