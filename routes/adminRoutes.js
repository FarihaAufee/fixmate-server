const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const {
  listUsers,
  updateUserRole,
  getStats,
  listBookings,
  listTransactions,
  listReviews,
  approveReview,
  rejectReview,
} = require("../controllers/adminController");
const {
  reconcileBookingPaymentRequest,
  listStripeEventsRequest,
  replayStripeEventRequest,
} = require("../controllers/paymentController");

const router = express.Router();

router.use(requireAuth, requireRole("admin"));

router.get("/users", listUsers);
router.patch("/users/:id/role", updateUserRole);
router.get("/stats", getStats);
router.get("/bookings", listBookings);
router.post(
  "/bookings/:bookingId/reconcile-payment",
  reconcileBookingPaymentRequest
);
router.get("/transactions", listTransactions);
router.get("/stripe-events", listStripeEventsRequest);
router.post("/stripe-events/:eventId/replay", replayStripeEventRequest);
router.get("/reviews", listReviews);
router.patch("/reviews/:id/approve", approveReview);
router.patch("/reviews/:id/reject", rejectReview);

module.exports = router;
