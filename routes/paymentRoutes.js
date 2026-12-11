const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const {
  createCheckoutSession,
  listMyPayments,
} = require("../controllers/paymentController");

const router = express.Router();

router.post(
  "/create-checkout-session",
  requireAuth,
  requireRole("customer"),
  createCheckoutSession
);
router.get("/mine", requireAuth, requireRole("customer"), listMyPayments);

module.exports = router;
