const mongoose = require("mongoose");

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

const REVIEW_STATUSES = ["pending", "approved", "rejected"];

const reviewSchema = new mongoose.Schema(
  {
    rating: { type: Number, required: true, min: 1, max: 5 },
    text: { type: String, required: true, trim: true, maxlength: 1000 },
    status: {
      type: String,
      enum: REVIEW_STATUSES,
      default: "pending",
      required: true,
    },
    submittedAt: { type: Date, default: Date.now, required: true },
    moderatedAt: { type: Date, default: null },
    moderatedBy: { type: String, trim: true, maxlength: 254, default: null },
  },
  { _id: false }
);

const bookingSchema = new mongoose.Schema(
  {
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: true,
    },
    serviceTitle: { type: String, required: true, trim: true, maxlength: 160 },
    serviceImage: { type: String, required: true, trim: true, maxlength: 2048 },
    category: { type: String, required: true, trim: true, maxlength: 80 },
    basePrice: { type: Number, required: true, min: 0 },
    technicianName: { type: String, required: true, trim: true, maxlength: 120 },
    technicianEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    customerName: { type: String, required: true, trim: true, maxlength: 120 },
    customerEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    customerPhone: { type: String, required: true, trim: true, maxlength: 40 },
    address: { type: String, required: true, trim: true, maxlength: 500 },
    preferredDate: { type: Date, required: true },
    problemDescription: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    status: {
      type: String,
      enum: BOOKING_STATUSES,
      default: "requested",
      required: true,
    },
    finalAmount: { type: Number, min: 0 },
    paymentStatus: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "unpaid",
      required: true,
    },
    stripeSessionId: { type: String, trim: true, maxlength: 255 },
    checkoutAttemptId: { type: String, trim: true, maxlength: 128, default: null },
    checkoutLock: {
      token: { type: String, trim: true, maxlength: 128, default: null },
      expiresAt: { type: Date, default: null },
    },
    review: { type: reviewSchema, default: null },
  },
  { timestamps: true, versionKey: false }
);

bookingSchema.index({ customerEmail: 1, createdAt: -1 });
bookingSchema.index({ technicianEmail: 1, createdAt: -1 });
bookingSchema.index({ serviceId: 1, customerEmail: 1, status: 1 });
bookingSchema.index({ "review.status": 1, "review.submittedAt": -1 });
bookingSchema.index(
  { serviceId: 1, customerEmail: 1 },
  {
    unique: true,
    name: "unique_active_booking",
    partialFilterExpression: {
      status: { $in: ["requested", "accepted", "in-progress"] },
    },
  }
);

module.exports =
  mongoose.models.Booking || mongoose.model("Booking", bookingSchema);
