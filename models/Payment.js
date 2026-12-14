const mongoose = require("mongoose");

const PAYMENT_STATUSES = ["paid", "refunded"];

const paymentSchema = new mongoose.Schema(
  {
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      unique: true,
    },
    serviceTitle: { type: String, required: true, trim: true, maxlength: 160 },
    customerName: { type: String, required: true, trim: true, maxlength: 120 },
    customerEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    technicianName: { type: String, required: true, trim: true, maxlength: 120 },
    technicianEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    amount: { type: Number, required: true, min: 0 },
    currency: {
      type: String,
      required: true,
      default: "usd",
      lowercase: true,
      maxlength: 10,
    },
    transactionId: { type: String, trim: true, maxlength: 255 },
    stripeSessionId: {
      type: String,
      required: true,
      trim: true,
      unique: true,
      maxlength: 255,
    },
    paymentStatus: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "paid",
      required: true,
    },
    paidAt: { type: Date, default: Date.now, required: true },
  },
  { timestamps: true, versionKey: false }
);

paymentSchema.index({ customerEmail: 1, createdAt: -1 });

module.exports =
  mongoose.models.Payment || mongoose.model("Payment", paymentSchema);
