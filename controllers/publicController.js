const { getMongoDb } = require("../config/db");
const Booking = require("../models/Booking");
const Service = require("../models/Service");
const { toPublicTestimonial } = require("../utils/reviews");

const PUBLIC_TESTIMONIAL_LIMIT = 12;

function normalizeCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function readGroupedCount(rows, key) {
  if (!Array.isArray(rows)) return 0;

  const match = rows.find((row) => row && row._id === key);
  return normalizeCount(match?.count);
}

function buildPlatformStats({ userRows, bookingRows, serviceRows }) {
  return {
    customers: readGroupedCount(userRows, "customer"),
    technicians: readGroupedCount(userRows, "technician"),
    completedBookings: normalizeCount(bookingRows?.[0]?.count),
    approvedServices: normalizeCount(serviceRows?.[0]?.count),
  };
}

async function getPlatformStats(_req, res, next) {
  try {
    const db = getMongoDb();
    const [userRows, bookingRows, serviceRows] = await Promise.all([
      db
        .collection("user")
        .aggregate([
          { $match: { role: { $in: ["customer", "technician"] } } },
          { $group: { _id: "$role", count: { $sum: 1 } } },
        ])
        .toArray(),
      Booking.aggregate([
        { $match: { status: "completed" } },
        { $count: "count" },
      ]),
      Service.aggregate([
        { $match: { approvalStatus: "approved", isAvailable: true } },
        { $count: "count" },
      ]),
    ]);

    return res.json({
      ok: true,
      data: buildPlatformStats({ userRows, bookingRows, serviceRows }),
      meta: { source: "database" },
    });
  } catch (error) {
    return next(error);
  }
}

async function listPublicTestimonials(_req, res, next) {
  try {
    const bookings = await Booking.find({ "review.status": "approved" })
      .sort({ "review.moderatedAt": -1, "review.submittedAt": -1, _id: -1 })
      .limit(PUBLIC_TESTIMONIAL_LIMIT)
      .lean();

    return res.json({
      ok: true,
      data: bookings.map((booking) => toPublicTestimonial(booking)),
      meta: { total: bookings.length },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  PUBLIC_TESTIMONIAL_LIMIT,
  buildPlatformStats,
  getPlatformStats,
  listPublicTestimonials,
};
