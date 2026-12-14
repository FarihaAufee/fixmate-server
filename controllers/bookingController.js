const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const Service = require("../models/Service");
const { parseReviewInput, toBookingReview } = require("../utils/reviews");
const { toCents } = require("../utils/money");

const ACTIVE_STATUSES = ["requested", "accepted", "in-progress"];
const TRANSITIONS = {
  requested: ["accepted", "rejected"],
  accepted: ["in-progress"],
  "in-progress": ["completed"],
};

const FIELD_LIMITS = {
  phone: 40,
  address: 500,
  problemDescription: 2000,
};

function getBody(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return {};
  }
  return req.body;
}

function getSessionEmail(req) {
  const email = req.auth?.user?.email;
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function rejectClientPaymentUpdate(res, body) {
  if (!Object.prototype.hasOwnProperty.call(body, "paymentStatus")) {
    return false;
  }

  res.status(400).json({
    ok: false,
    message: "paymentStatus cannot be updated through this endpoint",
  });
  return true;
}

function getSessionName(req, email) {
  const name = req.auth?.user?.name;
  return typeof name === "string" && name.trim() ? name.trim() : email;
}

function toBooking(doc) {
  const value = typeof doc.toObject === "function" ? doc.toObject() : doc;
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
    review: toBookingReview(value.review),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function sendValidationError(res, errors) {
  return res.status(400).json({
    ok: false,
    message: errors[0],
    errors,
  });
}

function parseRequiredString(value, name, maxLength, errors) {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${name} must be a non-empty string`);
    return null;
  }

  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    errors.push(`${name} must be at most ${maxLength} characters`);
    return null;
  }

  return trimmed;
}

function validateCreateInput(body) {
  const errors = [];
  const values = {};

  if (
    typeof body.serviceId !== "string" ||
    !mongoose.isValidObjectId(body.serviceId)
  ) {
    errors.push("serviceId must be a valid id");
  } else {
    values.serviceId = body.serviceId;
  }

  const phone = parseRequiredString(
    body.phone,
    "phone",
    FIELD_LIMITS.phone,
    errors
  );
  if (phone !== null) {
    values.customerPhone = phone;
  }

  const address = parseRequiredString(
    body.address,
    "address",
    FIELD_LIMITS.address,
    errors
  );
  if (address !== null) {
    values.address = address;
  }

  const problemDescription = parseRequiredString(
    body.problemDescription,
    "problemDescription",
    FIELD_LIMITS.problemDescription,
    errors
  );
  if (problemDescription !== null) {
    values.problemDescription = problemDescription;
  }

  if (typeof body.preferredDate !== "string" || body.preferredDate.trim() === "") {
    errors.push("preferredDate must be a valid date");
  } else {
    const preferredDate = new Date(body.preferredDate);
    if (Number.isNaN(preferredDate.getTime())) {
      errors.push("preferredDate must be a valid date");
    } else {
      values.preferredDate = preferredDate;
    }
  }

  return { values, errors };
}

async function createBooking(req, res, next) {
  try {
    const customerEmail = getSessionEmail(req);
    if (!customerEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const body = getBody(req);
    if (rejectClientPaymentUpdate(res, body)) {
      return;
    }

    const { values, errors } = validateCreateInput(body);
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const service = await Service.findById(values.serviceId);
    if (!service) {
      return res.status(404).json({ ok: false, message: "Service not found" });
    }

    if (service.approvalStatus !== "approved" || service.isAvailable !== true) {
      return res
        .status(400)
        .json({ ok: false, message: "Service is not available for booking" });
    }

    if (service.technicianEmail === customerEmail) {
      return res
        .status(403)
        .json({ ok: false, message: "You cannot book your own service" });
    }

    const duplicate = await Booking.findOne({
      serviceId: service._id,
      customerEmail,
      status: { $in: ACTIVE_STATUSES },
    }).lean();

    if (duplicate) {
      return res.status(409).json({
        ok: false,
        message: "You already have an active booking for this service",
      });
    }

    let booking;
    try {
      booking = await Booking.create({
        serviceId: service._id,
        serviceTitle: service.title,
        serviceImage: service.image,
        category: service.category,
        basePrice: service.basePrice,
        technicianName: service.technicianName,
        technicianEmail: service.technicianEmail,
        customerName: getSessionName(req, customerEmail),
        customerEmail,
        customerPhone: values.customerPhone,
        address: values.address,
        preferredDate: values.preferredDate,
        problemDescription: values.problemDescription,
        status: "requested",
        paymentStatus: "unpaid",
      });
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(409).json({
          ok: false,
          message: "You already have an active booking for this service",
        });
      }
      throw error;
    }

    return res.status(201).json({ ok: true, data: toBooking(booking) });
  } catch (error) {
    return next(error);
  }
}

async function listMyBookings(req, res, next) {
  try {
    const customerEmail = getSessionEmail(req);
    if (!customerEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const bookings = await Booking.find({ customerEmail })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    return res.json({
      ok: true,
      data: bookings.map((booking) => toBooking(booking)),
      meta: { total: bookings.length },
    });
  } catch (error) {
    return next(error);
  }
}

async function cancelBooking(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid booking id" });
    }

    if (rejectClientPaymentUpdate(res, getBody(req))) {
      return;
    }

    const booking = await Booking.findById(req.params.id);
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found" });
    }

    const customerEmail = getSessionEmail(req);
    if (!customerEmail || booking.customerEmail !== customerEmail) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    if (booking.status !== "requested") {
      return res.status(409).json({
        ok: false,
        message: "Only requested bookings can be cancelled",
      });
    }

    booking.status = "cancelled";
    await booking.save();

    return res.json({ ok: true, data: toBooking(booking) });
  } catch (error) {
    return next(error);
  }
}

async function listTechnicianBookings(req, res, next) {
  try {
    const technicianEmail = getSessionEmail(req);
    if (!technicianEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const bookings = await Booking.find({ technicianEmail })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    return res.json({
      ok: true,
      data: bookings.map((booking) => toBooking(booking)),
      meta: { total: bookings.length },
    });
  } catch (error) {
    return next(error);
  }
}

async function updateBookingStatus(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid booking id" });
    }

    const body = getBody(req);
    if (rejectClientPaymentUpdate(res, body)) {
      return;
    }

    const nextStatus = body.status;
    if (
      typeof nextStatus !== "string" ||
      !["accepted", "rejected", "in-progress", "completed"].includes(nextStatus)
    ) {
      return res.status(400).json({ ok: false, message: "Invalid booking status" });
    }

    const booking = await Booking.findById(req.params.id);
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found" });
    }

    const technicianEmail = getSessionEmail(req);
    if (!technicianEmail || booking.technicianEmail !== technicianEmail) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    const allowed = TRANSITIONS[booking.status] || [];
    if (!allowed.includes(nextStatus)) {
      return res.status(409).json({
        ok: false,
        message: `Cannot change booking from ${booking.status} to ${nextStatus}`,
      });
    }

    if (nextStatus === "completed") {
      if (toCents(body.finalAmount) === null) {
        return res.status(400).json({
          ok: false,
          message:
            "finalAmount must be greater than 0 with at most two decimal places",
        });
      }
      booking.finalAmount = body.finalAmount;
    } else if (Object.prototype.hasOwnProperty.call(body, "finalAmount")) {
      return res.status(400).json({
        ok: false,
        message: "finalAmount is only allowed when completing a booking",
      });
    }

    booking.status = nextStatus;
    await booking.save();

    return res.json({ ok: true, data: toBooking(booking) });
  } catch (error) {
    return next(error);
  }
}

async function submitBookingReview(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid booking id" });
    }

    const customerEmail = getSessionEmail(req);
    if (!customerEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const body = getBody(req);
    if (rejectClientPaymentUpdate(res, body)) {
      return;
    }

    const { values, errors } = parseReviewInput(body);
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const booking = await Booking.findById(req.params.id);
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found" });
    }

    if (booking.customerEmail !== customerEmail) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    if (booking.status !== "completed") {
      return res.status(409).json({
        ok: false,
        message: "Reviews can only be submitted for completed bookings",
      });
    }

    if (booking.review && booking.review.submittedAt) {
      return res.status(409).json({
        ok: false,
        message: "A review has already been submitted for this booking",
      });
    }

    const review = {
      rating: values.rating,
      text: values.review,
      status: "pending",
      submittedAt: new Date(),
      moderatedAt: null,
      moderatedBy: null,
    };

    const updated = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        customerEmail,
        status: "completed",
        review: null,
      },
      { $set: { review } },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) {
      return res.status(409).json({
        ok: false,
        message: "A review has already been submitted for this booking",
      });
    }

    return res.status(201).json({ ok: true, data: toBooking(updated) });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createBooking,
  listMyBookings,
  cancelBooking,
  listTechnicianBookings,
  rejectClientPaymentUpdate,
  updateBookingStatus,
  submitBookingReview,
};
