const mongoose = require("mongoose");
const { getMongoDb } = require("../config/db");
const Service = require("../models/Service");
const Booking = require("../models/Booking");
const Payment = require("../models/Payment");
const {
  REVIEW_STATUSES,
  toAdminReview,
} = require("../utils/reviews");

const USER_ROLES = ["customer", "technician", "admin"];
const ASSIGNABLE_ROLES = ["customer", "technician"];
const SERVICE_APPROVAL_STATUSES = ["pending", "approved", "rejected"];
const BOOKING_STATUSES = [
  "requested",
  "accepted",
  "rejected",
  "in-progress",
  "completed",
  "cancelled",
];
const PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "failed",
  "expired",
  "refunded",
];
const MAX_LIMIT = 100;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getBody(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return {};
  }
  return req.body;
}

function sendValidationError(res, errors) {
  return res.status(400).json({
    ok: false,
    message: errors[0],
    errors,
  });
}

function parseQueryString(value, name, errors, maxLength) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string") {
    errors.push(`${name} must be a single string`);
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.length > maxLength) {
    errors.push(`${name} must be at most ${maxLength} characters`);
    return null;
  }

  return trimmed;
}

function parseQueryInteger(value, name, errors, defaultValue) {
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    errors.push(`${name} must be a positive integer`);
    return defaultValue;
  }

  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    errors.push(`${name} must be a positive integer`);
    return defaultValue;
  }

  return number;
}

function parseEnum(value, name, allowed, errors) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string" || !allowed.includes(value)) {
    errors.push(`${name} must be one of ${allowed.join(", ")}`);
    return null;
  }

  return value;
}

function parseDate(value, name, errors) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${name} must be a valid date`);
    return null;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    errors.push(`${name} must be a valid date`);
    return null;
  }

  return date;
}

function parsePagination(query, errors) {
  const page = parseQueryInteger(query.page, "page", errors, 1);
  const requestedLimit = parseQueryInteger(query.limit, "limit", errors, 20);
  return { page, limit: Math.min(requestedLimit, MAX_LIMIT) };
}

function toAdminUser(doc) {
  return {
    id: (doc._id || doc.id).toString(),
    name: doc.name ?? null,
    email: doc.email,
    role: doc.role ?? "customer",
    phone: doc.phone ?? null,
    area: doc.area ?? null,
    image: doc.image ?? null,
    createdAt: doc.createdAt ?? null,
  };
}

function toAdminBooking(value) {
  return {
    id: value._id.toString(),
    serviceId: value.serviceId.toString(),
    serviceTitle: value.serviceTitle,
    serviceImage: value.serviceImage,
    category: value.category,
    basePrice: value.basePrice,
    technicianName: value.technicianName,
    technicianEmail: value.technicianEmail,
    customerName: value.customerName,
    customerEmail: value.customerEmail,
    customerPhone: value.customerPhone,
    address: value.address,
    preferredDate: value.preferredDate,
    problemDescription: value.problemDescription,
    status: value.status,
    finalAmount: value.finalAmount ?? null,
    paymentStatus: value.paymentStatus,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function toAdminPayment(value) {
  return {
    id: value._id.toString(),
    bookingId: value.bookingId.toString(),
    serviceTitle: value.serviceTitle,
    customerName: value.customerName,
    customerEmail: value.customerEmail,
    technicianName: value.technicianName,
    technicianEmail: value.technicianEmail,
    amount: value.amount,
    currency: value.currency,
    transactionId: value.transactionId ?? null,
    stripeSessionId: value.stripeSessionId,
    paymentStatus: value.paymentStatus,
    paidAt: value.paidAt,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

async function listUsers(req, res, next) {
  try {
    const errors = [];
    const role = parseEnum(req.query.role, "role", USER_ROLES, errors);
    const search = parseQueryString(req.query.search, "search", errors, 200);
    const { page, limit } = parsePagination(req.query, errors);

    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const filter = {};
    if (role) {
      filter.role = role;
    }
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: "i" };
      filter.$or = [{ name: regex }, { email: regex }, { phone: regex }];
    }

    const collection = getMongoDb().collection("user");
    const skip = (page - 1) * limit;
    const [total, users] = await Promise.all([
      collection.countDocuments(filter),
      collection
        .find(filter, {
          projection: {
            _id: 1,
            name: 1,
            email: 1,
            role: 1,
            phone: 1,
            area: 1,
            image: 1,
            createdAt: 1,
          },
        })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
    ]);

    return res.json({
      ok: true,
      data: users.map((user) => toAdminUser(user)),
      meta: {
        page,
        limit,
        total,
        hasMore: skip + users.length < total,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function updateUserRole(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid user id" });
    }

    const body = getBody(req);
    if (
      typeof body.role !== "string" ||
      !ASSIGNABLE_ROLES.includes(body.role)
    ) {
      return res
        .status(400)
        .json({ ok: false, message: "role must be one of customer, technician" });
    }

    const objectId = new mongoose.Types.ObjectId(req.params.id);
    const collection = getMongoDb().collection("user");
    const user = await collection.findOne({
      $or: [{ _id: objectId }, { id: req.params.id }],
    });

    if (!user) {
      return res.status(404).json({ ok: false, message: "User not found" });
    }

    const sessionUserId = String(req.auth?.user?.id ?? "");
    const sessionEmail = String(req.auth?.user?.email ?? "").trim().toLowerCase();
    if (
      (sessionUserId && user._id.toString() === sessionUserId) ||
      (sessionEmail && String(user.email).trim().toLowerCase() === sessionEmail)
    ) {
      return res
        .status(403)
        .json({ ok: false, message: "You cannot change your own role" });
    }

    await collection.updateOne(
      { _id: user._id },
      { $set: { role: body.role, updatedAt: new Date() } }
    );

    return res.json({
      ok: true,
      data: toAdminUser({ ...user, role: body.role }),
    });
  } catch (error) {
    return next(error);
  }
}

async function getStats(_req, res, next) {
  try {
    const db = getMongoDb();
    const [userRows, serviceRows, bookingRows, paymentCount, revenueRows] =
      await Promise.all([
        db
          .collection("user")
          .aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }])
          .toArray(),
        Service.aggregate([
          { $group: { _id: "$approvalStatus", count: { $sum: 1 } } },
        ]),
        Booking.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
        Payment.countDocuments({}),
        Payment.aggregate([
          { $match: { paymentStatus: "paid" } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ]),
      ]);

    const usersByRole = { customer: 0, technician: 0, admin: 0 };
    let usersTotal = 0;
    for (const row of userRows) {
      usersTotal += row.count;
      if (row._id in usersByRole) {
        usersByRole[row._id] = row.count;
      }
    }

    const servicesByStatus = { pending: 0, approved: 0, rejected: 0 };
    let servicesTotal = 0;
    for (const row of serviceRows) {
      servicesTotal += row.count;
      if (row._id in servicesByStatus) {
        servicesByStatus[row._id] = row.count;
      }
    }

    const bookingsByStatus = {};
    for (const status of BOOKING_STATUSES) {
      bookingsByStatus[status] = 0;
    }
    let bookingsTotal = 0;
    for (const row of bookingRows) {
      bookingsTotal += row.count;
      if (row._id in bookingsByStatus) {
        bookingsByStatus[row._id] = row.count;
      }
    }

    const totalRevenue = Math.round((revenueRows[0]?.total || 0) * 100) / 100;

    return res.json({
      ok: true,
      data: {
        users: { total: usersTotal, byRole: usersByRole },
        services: { total: servicesTotal, byApprovalStatus: servicesByStatus },
        bookings: { total: bookingsTotal, byStatus: bookingsByStatus },
        payments: { total: paymentCount, totalRevenue, currency: "usd" },
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function listBookings(req, res, next) {
  try {
    const errors = [];
    const status = parseEnum(req.query.status, "status", BOOKING_STATUSES, errors);
    const paymentStatus = parseEnum(
      req.query.paymentStatus,
      "paymentStatus",
      PAYMENT_STATUSES,
      errors
    );
    const { page, limit } = parsePagination(req.query, errors);

    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const filter = {};
    if (status) {
      filter.status = status;
    }
    if (paymentStatus) {
      filter.paymentStatus = paymentStatus;
    }

    const skip = (page - 1) * limit;
    const [total, bookings] = await Promise.all([
      Booking.countDocuments(filter),
      Booking.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    return res.json({
      ok: true,
      data: bookings.map((booking) => toAdminBooking(booking)),
      meta: {
        page,
        limit,
        total,
        hasMore: skip + bookings.length < total,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function listTransactions(req, res, next) {
  try {
    const errors = [];
    const from = parseDate(req.query.from, "from", errors);
    const to = parseDate(req.query.to, "to", errors);
    const technicianEmail = parseQueryString(
      req.query.technicianEmail,
      "technicianEmail",
      errors,
      254
    );
    const { page, limit } = parsePagination(req.query, errors);

    if (from && to && from > to) {
      errors.push("from cannot be after to");
    }

    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const filter = {};
    if (from || to) {
      filter.paidAt = {};
      if (from) {
        filter.paidAt.$gte = from;
      }
      if (to) {
        filter.paidAt.$lte = to;
      }
    }
    if (technicianEmail) {
      filter.technicianEmail = technicianEmail.toLowerCase();
    }

    const skip = (page - 1) * limit;
    const [total, payments] = await Promise.all([
      Payment.countDocuments(filter),
      Payment.find(filter)
        .sort({ paidAt: -1, createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    return res.json({
      ok: true,
      data: payments.map((payment) => toAdminPayment(payment)),
      meta: {
        page,
        limit,
        total,
        hasMore: skip + payments.length < total,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function listReviews(req, res, next) {
  try {
    const errors = [];
    const status = parseEnum(req.query.status, "status", REVIEW_STATUSES, errors);

    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const filter = { "review.status": { $in: REVIEW_STATUSES } };
    if (status) {
      filter["review.status"] = status;
    }

    const bookings = await Booking.find(filter)
      .sort({ "review.submittedAt": -1, _id: -1 })
      .lean();

    return res.json({
      ok: true,
      data: bookings.map((booking) => toAdminReview(booking)),
      meta: { total: bookings.length },
    });
  } catch (error) {
    return next(error);
  }
}

async function setReviewStatus(req, res, next, status) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid review id" });
    }

    const booking = await Booking.findOneAndUpdate(
      {
        _id: req.params.id,
        "review.status": { $in: REVIEW_STATUSES },
      },
      {
        $set: {
          "review.status": status,
          "review.moderatedAt": new Date(),
          "review.moderatedBy": String(req.auth?.user?.email ?? "")
            .trim()
            .toLowerCase(),
        },
      },
      { new: true, runValidators: true }
    ).lean();

    if (!booking) {
      return res.status(404).json({ ok: false, message: "Review not found" });
    }

    return res.json({ ok: true, data: toAdminReview(booking) });
  } catch (error) {
    return next(error);
  }
}

function approveReview(req, res, next) {
  return setReviewStatus(req, res, next, "approved");
}

function rejectReview(req, res, next) {
  return setReviewStatus(req, res, next, "rejected");
}

module.exports = {
  listUsers,
  updateUserRole,
  getStats,
  listBookings,
  listTransactions,
  listReviews,
  approveReview,
  rejectReview,
};
