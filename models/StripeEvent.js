const mongoose = require("mongoose");

const STRIPE_EVENT_STATUSES = [
  "processing",
  "processed",
  "failed_retryable",
  "failed_permanent",
];

const stripeEventSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 255,
    },
    type: { type: String, required: true, trim: true, maxlength: 120 },
    status: {
      type: String,
      enum: STRIPE_EVENT_STATUSES,
      default: "processing",
      required: true,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      default: null,
    },
    sessionId: { type: String, trim: true, maxlength: 255, default: null },
    attempts: { type: Number, default: 0, min: 0 },
    lockedUntil: { type: Date, default: null },
    leaseToken: { type: String, trim: true, maxlength: 128, default: null },
    lastError: { type: String, trim: true, maxlength: 2000, default: null },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false }
);

stripeEventSchema.index({ status: 1, lockedUntil: 1 });

module.exports =
  mongoose.models.StripeEvent ||
  mongoose.model("StripeEvent", stripeEventSchema);
