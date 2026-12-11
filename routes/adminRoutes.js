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

const router = express.Router();

router.use(requireAuth, requireRole("admin"));

router.get("/users", listUsers);
router.patch("/users/:id/role", updateUserRole);
router.get("/stats", getStats);
router.get("/bookings", listBookings);
router.get("/transactions", listTransactions);
router.get("/reviews", listReviews);
router.patch("/reviews/:id/approve", approveReview);
router.patch("/reviews/:id/reject", rejectReview);

module.exports = router;
