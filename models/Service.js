const mongoose = require("mongoose");

const serviceSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    category: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, required: true, trim: true, maxlength: 5000 },
    image: { type: String, required: true, trim: true, maxlength: 2048 },
    basePrice: { type: Number, required: true, min: 0 },
    estimatedDuration: { type: String, required: true, trim: true, maxlength: 80 },
    serviceMode: { type: String, required: true, trim: true, maxlength: 80 },
    serviceArea: { type: String, required: true, trim: true, maxlength: 160 },
    technicianName: { type: String, required: true, trim: true, maxlength: 120 },
    technicianEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    approvalStatus: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      required: true,
    },
    isAvailable: { type: Boolean, default: true, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { versionKey: false }
);

serviceSchema.index({ approvalStatus: 1, isAvailable: 1, createdAt: -1 });
serviceSchema.index({ technicianEmail: 1, createdAt: -1 });
serviceSchema.index({ approvalStatus: 1, isAvailable: 1, category: 1 });
serviceSchema.index({ approvalStatus: 1, isAvailable: 1, basePrice: 1 });

module.exports = mongoose.models.Service || mongoose.model("Service", serviceSchema);
