const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const {
  createBooking,
  listMyBookings,
  cancelBooking,
  listTechnicianBookings,
  updateBookingStatus,
  submitBookingReview,
} = require("../controllers/bookingController");

const router = express.Router();

router.post("/", requireAuth, requireRole("customer"), createBooking);
router.get("/mine", requireAuth, requireRole("customer"), listMyBookings);
router.get(
  "/technician",
  requireAuth,
  requireRole("technician"),
  listTechnicianBookings
);
router.patch("/:id/cancel", requireAuth, requireRole("customer"), cancelBooking);
router.patch(
  "/:id/status",
  requireAuth,
  requireRole("technician"),
  updateBookingStatus
);
router.post("/:id/review", requireAuth, requireRole("customer"), submitBookingReview);

module.exports = router;
