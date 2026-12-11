const mongoose = require("mongoose");
const Stripe = require("stripe");
const Booking = require("../models/Booking");
const Payment = require("../models/Payment");

const CURRENCY = "usd";
const PAID_STATUS = "paid";

let stripeClient;
let webhookClient;

function getStripe() {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    const error = new Error("Stripe is not configured");
    error.statusCode = 500;
    throw error;
  }

  if (!stripeClient) {
    stripeClient = new Stripe(secretKey);
  }

  return stripeClient;
}

function getWebhookClient() {
  if (!webhookClient) {
    webhookClient = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_webhook_only");
  }
  return webhookClient;
}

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

function toPayment(doc) {
  const value = typeof doc.toObject === "function" ? doc.toObject() : doc;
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

function getClientUrl() {
  return process.env.CLIENT_URL || "http://localhost:3000";
}

function getSuccessUrl() {
  return (
    process.env.STRIPE_SUCCESS_URL ||
    `${getClientUrl()}/payment/success?session_id={CHECKOUT_SESSION_ID}`
  );
}

function getCancelUrl() {
  return process.env.STRIPE_CANCEL_URL || `${getClientUrl()}/payment/cancel`;
}

function normalizeStripeError(error) {
  if (error && typeof error.type === "string" && error.type.startsWith("Stripe")) {
    error.statusCode = 500;
    error.message = "Payment provider error";
  }
  return error;
}

async function createCheckoutSession(req, res, next) {
  try {
    const customerEmail = getSessionEmail(req);
    if (!customerEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const body = getBody(req);
    if (
      typeof body.bookingId !== "string" ||
      !mongoose.isValidObjectId(body.bookingId)
    ) {
      return res.status(400).json({ ok: false, message: "bookingId must be a valid id" });
    }

    const booking = await Booking.findById(body.bookingId);
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found" });
    }

    if (booking.customerEmail !== customerEmail) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    if (booking.status !== "completed") {
      return res
        .status(409)
        .json({ ok: false, message: "Only completed bookings can be paid" });
    }

    if (booking.paymentStatus !== "unpaid") {
      return res.status(409).json({ ok: false, message: "Booking is already paid" });
    }

    if (
      typeof booking.finalAmount !== "number" ||
      !Number.isFinite(booking.finalAmount) ||
      booking.finalAmount <= 0
    ) {
      return res.status(400).json({ ok: false, message: "Booking has no payable amount" });
    }

    const amountCents = Math.round(booking.finalAmount * 100);
    const stripe = getStripe();

    if (booking.stripeSessionId) {
      try {
        const existing = await stripe.checkout.sessions.retrieve(booking.stripeSessionId);
        if (existing && existing.status === "complete") {
          return res.status(409).json({
            ok: false,
            message: "Checkout session already completed",
          });
        }
        if (
          existing &&
          existing.status === "open" &&
          existing.url &&
          existing.amount_total === amountCents &&
          existing.currency === CURRENCY
        ) {
          return res.json({
            ok: true,
            data: {
              bookingId: booking._id.toString(),
              sessionId: existing.id,
              url: existing.url,
            },
          });
        }
      } catch {
        // Fall through and create a fresh session.
      }
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: CURRENCY,
            product_data: { name: booking.serviceTitle },
            unit_amount: amountCents,
          },
          quantity: 1,
        },
      ],
      customer_email: booking.customerEmail,
      metadata: {
        bookingId: booking._id.toString(),
        customerEmail: booking.customerEmail,
      },
      success_url: getSuccessUrl(),
      cancel_url: getCancelUrl(),
    });

    booking.stripeSessionId = session.id;
    await booking.save();

    return res.status(201).json({
      ok: true,
      data: {
        bookingId: booking._id.toString(),
        sessionId: session.id,
        url: session.url,
      },
    });
  } catch (error) {
    return next(normalizeStripeError(error));
  }
}

async function listMyPayments(req, res, next) {
  try {
    const customerEmail = getSessionEmail(req);
    if (!customerEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const payments = await Payment.find({ customerEmail })
      .sort({ paidAt: -1, createdAt: -1 })
      .lean();

    return res.json({
      ok: true,
      data: payments.map((payment) => toPayment(payment)),
      meta: { total: payments.length },
    });
  } catch (error) {
    return next(error);
  }
}

async function stripeWebhook(req, res, next) {
  try {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      return res.status(500).json({ ok: false, message: "Webhook is not configured" });
    }

    const signature = req.headers["stripe-signature"];
    let event;
    try {
      event = getWebhookClient().webhooks.constructEvent(
        req.body,
        signature,
        webhookSecret
      );
    } catch {
      return res
        .status(400)
        .json({ ok: false, message: "Invalid webhook signature" });
    }

    console.log(`Stripe webhook event ${event.id} (${event.type})`);

    if (event.type !== "checkout.session.completed") {
      return res.json({ ok: true, received: true });
    }

    const session = event.data?.object || {};
    if (session.payment_status !== PAID_STATUS) {
      return res.json({ ok: true, received: true });
    }

    const metadata = session.metadata || {};
    const bookingId = metadata.bookingId;
    const customerEmail =
      typeof metadata.customerEmail === "string"
        ? metadata.customerEmail.trim().toLowerCase()
        : "";

    if (!mongoose.isValidObjectId(bookingId) || !customerEmail) {
      return res.status(400).json({ ok: false, message: "Invalid payment metadata" });
    }

    const booking = await Booking.findById(bookingId);
    if (!booking) {
      return res.status(400).json({ ok: false, message: "Booking not found" });
    }

    if (booking.customerEmail !== customerEmail) {
      return res.status(400).json({ ok: false, message: "Payment metadata mismatch" });
    }

    if (booking.status !== "completed") {
      return res.status(400).json({ ok: false, message: "Booking is not completed" });
    }

    if (booking.stripeSessionId && booking.stripeSessionId !== session.id) {
      return res.status(400).json({ ok: false, message: "Payment session mismatch" });
    }

    const expectedAmount = Math.round(Number(booking.finalAmount) * 100);
    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
      return res.status(400).json({ ok: false, message: "Booking has no payable amount" });
    }

    if (
      session.amount_total !== expectedAmount ||
      String(session.currency || "").toLowerCase() !== CURRENCY
    ) {
      return res.status(400).json({ ok: false, message: "Payment amount mismatch" });
    }

    if (booking.paymentStatus === PAID_STATUS) {
      return res.json({ ok: true, received: true });
    }

    const updated = await Booking.findOneAndUpdate(
      { _id: booking._id, paymentStatus: "unpaid" },
      { $set: { paymentStatus: PAID_STATUS } },
      { new: true }
    );

    if (!updated) {
      return res.json({ ok: true, received: true });
    }

    const paymentIntent = session.payment_intent;
    const transactionId =
      typeof paymentIntent === "string" ? paymentIntent : paymentIntent?.id;

    try {
      await Payment.create({
        bookingId: booking._id,
        serviceTitle: booking.serviceTitle,
        customerName: booking.customerName,
        customerEmail: booking.customerEmail,
        technicianName: booking.technicianName,
        technicianEmail: booking.technicianEmail,
        amount: booking.finalAmount,
        currency: CURRENCY,
        transactionId,
        stripeSessionId: session.id,
        paymentStatus: PAID_STATUS,
        paidAt: new Date(),
      });
    } catch (error) {
      if (error && error.code === 11000) {
        return res.json({ ok: true, received: true });
      }
      throw error;
    }

    return res.json({ ok: true, received: true });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createCheckoutSession,
  listMyPayments,
  stripeWebhook,
};
