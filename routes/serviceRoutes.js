const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const {
  createService,
  listMyServices,
  updateOwnService,
  deleteOwnService,
  listAllServices,
  approveService,
  rejectService,
  listPublicServices,
  getPublicServiceById,
} = require("../controllers/serviceController");

const router = express.Router();

router.get("/mine", requireAuth, requireRole("technician"), listMyServices);
router.get("/admin", requireAuth, requireRole("admin"), listAllServices);
router.patch("/admin/:id/approve", requireAuth, requireRole("admin"), approveService);
router.patch("/admin/:id/reject", requireAuth, requireRole("admin"), rejectService);

router.post("/", requireAuth, requireRole("technician"), createService);
router.patch("/:id", requireAuth, requireRole("technician"), updateOwnService);
router.delete("/:id", requireAuth, requireRole("technician"), deleteOwnService);

router.get("/", listPublicServices);
router.get("/:id", getPublicServiceById);

module.exports = router;
