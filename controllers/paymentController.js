const crypto = require("node:crypto");
const mongoose = require("mongoose");
const Stripe = require("stripe");
const Booking = require("../models/Booking");
const Payment = require("../models/Payment");
const StripeEvent = require("../models/StripeEvent");
const { toCents } = require("../utils/money");

const CURRENCY = "usd";
const PAID_STATUS = "paid";
const FAILED_STATUS = "failed";
const EXPIRED_STATUS = "expired";
const REFUNDED_STATUS = "refunded";
const CHECKOUT_SESSION_OPEN = "open";
const CHECKOUT_SESSION_COMPLETE = "complete";
const CHECKOUT_SESSION_EXPIRED = "expired";
const RETRYABLE_PAYMENT_STATUSES = new Set([
  "unpaid",
  FAILED_STATUS,
  EXPIRED_STATUS,
]);
const CHECKOUT_LOCK_TTL_MS = 2 * 60 * 1000;
const STRIPE_EVENT_LOCK_TTL_MS = 5 * 60 * 1000;
const STRIPE_EVENT_DUPLICATE_STATUSES = new Set([
  "processed",
  "failed_permanent",
]);
const STRIPE_EVENT_REPLAYABLE_STATUSES = new Set(["failed_retryable"]);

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

function isStripeResourceMissing(error) {
  return Boolean(
    error &&
      (error.code === "resource_missing" || error.statusCode === 404)
  );
}

function isReusableOpenSession(session, amountCents) {
  return Boolean(
    session &&
      session.status === CHECKOUT_SESSION_OPEN &&
      session.url &&
      session.amount_total === amountCents &&
      String(session.currency || "").toLowerCase() === CURRENCY
  );
}

function isPaidCheckoutSession(session) {
  return Boolean(
    session &&
      session.status === CHECKOUT_SESSION_COMPLETE &&
      session.payment_status === PAID_STATUS
  );
}

function getStripeObjectId(value) {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && typeof value.id === "string") {
    return value.id;
  }
  return null;
}

function getStripeTimestampSeconds(...values) {
  for (const value of values) {
    if (Number.isInteger(value) && value > 0) return value;
    if (value && typeof value === "object") {
      if (Number.isInteger(value.created) && value.created > 0) return value.created;
    }
  }
  return null;
}

function getPaymentPaidAt({ session, paymentIntent = null, now = () => new Date() }) {
  const seconds = getStripeTimestampSeconds(
    session?.payment_intent?.created,
    paymentIntent?.created,
    session?.created
  );
  if (seconds) return new Date(seconds * 1000);
  return now();
}

function getMetadataEmail(metadata) {
  const email = metadata?.customerEmail;
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function getMetadataString(metadata, key) {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

async function expireObsoleteSession(stripe, sessionId) {
  try {
    return await stripe.checkout.sessions.expire(sessionId);
  } catch (error) {
    if (isStripeResourceMissing(error)) {
      return { status: CHECKOUT_SESSION_EXPIRED };
    }

    let current;
    try {
      current = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (retrieveError) {
      if (isStripeResourceMissing(retrieveError)) {
        return { status: CHECKOUT_SESSION_EXPIRED };
      }
      throw retrieveError;
    }

    if (
      current?.status === CHECKOUT_SESSION_COMPLETE ||
      current?.status === CHECKOUT_SESSION_EXPIRED
    ) {
      return current;
    }

    throw error;
  }
}

async function startCheckoutSession({
  bookingId,
  customerEmail,
  stripe,
  bookingModel = Booking,
  now = () => new Date(),
  createLockToken = () => crypto.randomUUID(),
  createAttemptId = () => crypto.randomUUID(),
  lockTtlMs = CHECKOUT_LOCK_TTL_MS,
}) {
  const booking = await bookingModel.findById(bookingId);
  if (!booking) {
    return { status: 404, body: { ok: false, message: "Booking not found" } };
  }

  if (booking.customerEmail !== customerEmail) {
    return { status: 403, body: { ok: false, message: "Forbidden" } };
  }

  if (booking.status !== "completed") {
    return {
      status: 409,
      body: { ok: false, message: "Only completed bookings can be paid" },
    };
  }

  if (!RETRYABLE_PAYMENT_STATUSES.has(booking.paymentStatus)) {
    const message =
      booking.paymentStatus === PAID_STATUS
        ? "Booking is already paid"
        : "Booking is not payable";
    return { status: 409, body: { ok: false, message } };
  }

  const amountCents = toCents(booking.finalAmount);
  if (amountCents === null) {
    return {
      status: 400,
      body: { ok: false, message: "Booking has an invalid payable amount" },
    };
  }

  const lockBookingId = booking._id;
  const lockToken = createLockToken();
  const nowDate = now();
  const lockExpiresAt = new Date(nowDate.getTime() + lockTtlMs);

  const claimed = await bookingModel.findOneAndUpdate(
    {
      _id: lockBookingId,
      customerEmail,
      status: "completed",
      paymentStatus: { $in: [...RETRYABLE_PAYMENT_STATUSES] },
      $or: [
        { "checkoutLock.token": null },
        { "checkoutLock.expiresAt": { $lte: nowDate } },
      ],
    },
    {
      $set: {
        paymentStatus: "unpaid",
        "checkoutLock.token": lockToken,
        "checkoutLock.expiresAt": lockExpiresAt,
      },
    },
    { new: true }
  );

  if (!claimed) {
    const current = await bookingModel.findById(bookingId);
    if (!current) {
      return { status: 404, body: { ok: false, message: "Booking not found" } };
    }
    if (current.customerEmail !== customerEmail) {
      return { status: 403, body: { ok: false, message: "Forbidden" } };
    }
    if (current.status !== "completed") {
      return {
        status: 409,
        body: { ok: false, message: "Only completed bookings can be paid" },
      };
    }
    if (!RETRYABLE_PAYMENT_STATUSES.has(current.paymentStatus)) {
      const message =
        current.paymentStatus === PAID_STATUS
          ? "Booking is already paid"
          : "Booking is not payable";
      return { status: 409, body: { ok: false, message } };
    }
    return {
      status: 409,
      body: { ok: false, message: "Checkout is already in progress for this booking" },
    };
  }

  try {
    let activeBooking = claimed;
    const bookingLabel = activeBooking._id.toString();

    if (activeBooking.stripeSessionId) {
      let existingSession;
      try {
        existingSession = await stripe.checkout.sessions.retrieve(
          activeBooking.stripeSessionId
        );
      } catch (error) {
        if (!isStripeResourceMissing(error)) {
          throw error;
        }
        existingSession = null;
      }

      if (existingSession) {
        if (isReusableOpenSession(existingSession, amountCents)) {
          return {
            status: 200,
            body: {
              ok: true,
              data: {
                bookingId: bookingLabel,
                sessionId: existingSession.id,
                url: existingSession.url,
              },
            },
          };
        }

        if (existingSession.status === CHECKOUT_SESSION_COMPLETE) {
          return {
            status: 409,
            body: { ok: false, message: "Checkout session already completed" },
          };
        }

        if (existingSession.status === CHECKOUT_SESSION_OPEN) {
          const expired = await expireObsoleteSession(stripe, existingSession.id);
          if (expired?.status === CHECKOUT_SESSION_COMPLETE) {
            return {
              status: 409,
              body: { ok: false, message: "Checkout session already completed" },
            };
          }
          if (expired?.status !== CHECKOUT_SESSION_EXPIRED) {
            return {
              status: 409,
              body: {
                ok: false,
                message: "Unable to expire the previous checkout session",
              },
            };
          }
        } else if (existingSession.status !== CHECKOUT_SESSION_EXPIRED) {
          return {
            status: 409,
            body: {
              ok: false,
              message: "Unable to replace the previous checkout session",
            },
          };
        }
      }

      const rotated = await bookingModel.findOneAndUpdate(
        {
          _id: activeBooking._id,
          "checkoutLock.token": lockToken,
          stripeSessionId: activeBooking.stripeSessionId,
        },
        {
          $set: {
            stripeSessionId: null,
            checkoutAttemptId: createAttemptId(),
          },
        },
        { new: true }
      );

      if (!rotated) {
        return {
          status: 409,
          body: { ok: false, message: "Checkout state changed; retry" },
        };
      }
      activeBooking = rotated;
    }

    let attemptId = activeBooking.checkoutAttemptId;
    if (!attemptId) {
      attemptId = createAttemptId();
      const withAttempt = await bookingModel.findOneAndUpdate(
        {
          _id: activeBooking._id,
          "checkoutLock.token": lockToken,
          checkoutAttemptId: null,
        },
        { $set: { checkoutAttemptId: attemptId } },
        { new: true }
      );

      if (!withAttempt) {
        return {
          status: 409,
          body: { ok: false, message: "Checkout state changed; retry" },
        };
      }
      activeBooking = withAttempt;
    }

    const currentAmountCents = toCents(activeBooking.finalAmount);
    if (currentAmountCents === null || currentAmountCents !== amountCents) {
      return {
        status: 409,
        body: { ok: false, message: "Booking amount changed; retry" },
      };
    }

    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        payment_method_types: ["card"],
        line_items: [
          {
            price_data: {
              currency: CURRENCY,
              product_data: { name: activeBooking.serviceTitle },
              unit_amount: amountCents,
            },
            quantity: 1,
          },
        ],
        customer_email: activeBooking.customerEmail,
        metadata: {
          bookingId: bookingLabel,
          customerEmail: activeBooking.customerEmail,
          checkoutAttemptId: attemptId,
        },
        payment_intent_data: {
          metadata: {
            bookingId: bookingLabel,
            customerEmail: activeBooking.customerEmail,
            checkoutAttemptId: attemptId,
          },
        },
        success_url: getSuccessUrl(),
        cancel_url: getCancelUrl(),
      },
      { idempotencyKey: `fixmate-checkout-${bookingLabel}-${attemptId}` }
    );

    const saved = await bookingModel.findOneAndUpdate(
      {
        _id: activeBooking._id,
        "checkoutLock.token": lockToken,
        status: "completed",
        paymentStatus: "unpaid",
        stripeSessionId: null,
      },
      {
        $set: {
          stripeSessionId: session.id,
          checkoutAttemptId: attemptId,
        },
      },
      { new: true }
    );

    if (!saved) {
      const current = await bookingModel.findById(activeBooking._id);
      if (current?.stripeSessionId === session.id) {
        return {
          status: 200,
          body: {
            ok: true,
            data: {
              bookingId: bookingLabel,
              sessionId: session.id,
              url: session.url,
            },
          },
        };
      }

      const otherLockIsActive =
        current?.checkoutLock?.token &&
        current.checkoutLock.token !== lockToken &&
        current.checkoutLock.expiresAt &&
        new Date(current.checkoutLock.expiresAt).getTime() > nowDate.getTime();
      if (otherLockIsActive && current.checkoutAttemptId === attemptId) {
        return {
          status: 409,
          body: {
            ok: false,
            message: "Checkout is already in progress for this booking",
          },
        };
      }

      await stripe.checkout.sessions.expire(session.id);
      await bookingModel.updateOne(
        {
          _id: activeBooking._id,
          stripeSessionId: null,
          checkoutAttemptId: attemptId,
        },
        { $set: { checkoutAttemptId: createAttemptId() } }
      );
      return {
        status: 409,
        body: { ok: false, message: "Checkout state changed; retry" },
      };
    }

    return {
      status: 201,
      body: {
        ok: true,
        data: {
          bookingId: bookingLabel,
          sessionId: session.id,
          url: session.url,
        },
      },
    };
  } finally {
    await bookingModel
      .updateOne(
        { _id: lockBookingId, "checkoutLock.token": lockToken },
        {
          $set: {
            "checkoutLock.token": null,
            "checkoutLock.expiresAt": null,
          },
        }
      )
      .catch(() => {});
  }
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

    const result = await startCheckoutSession({
      bookingId: body.bookingId,
      customerEmail,
      stripe: getStripe(),
    });

    return res.status(result.status).json(result.body);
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

function getEventErrorMessage(error) {
  const message =
    error && typeof error.message === "string" ? error.message : "Unknown error";
  return message.slice(0, 2000);
}

async function claimStripeEvent({
  event,
  eventModel = StripeEvent,
  now = () => new Date(),
  force = false,
}) {
  const nowDate = now();
  const leaseUntil = new Date(nowDate.getTime() + STRIPE_EVENT_LOCK_TTL_MS);
  const leaseToken = crypto.randomUUID();

  try {
    const record = await eventModel.create({
      eventId: event.id,
      type: event.type,
      status: "processing",
      attempts: 1,
      lockedUntil: leaseUntil,
      leaseToken,
    });
    return { claimed: true, record, leaseToken };
  } catch (error) {
    if (!error || error.code !== 11000) {
      throw error;
    }
  }

  const existing = await eventModel.findOne({ eventId: event.id });
  if (!existing) {
    return { claimed: false, busy: true };
  }

  if (STRIPE_EVENT_DUPLICATE_STATUSES.has(existing.status)) {
    return { claimed: false, duplicate: true, record: existing };
  }

  if (!force && !STRIPE_EVENT_REPLAYABLE_STATUSES.has(existing.status)) {
    // default path: do not replay retryable failures automatically except explicit replay
  }

  if (
    existing.status === "processing" &&
    existing.lockedUntil &&
    new Date(existing.lockedUntil).getTime() > nowDate.getTime()
  ) {
    return { claimed: false, busy: true, record: existing };
  }

  // Only claim retryable/expired-processing records (or force for admin replay of retryable).
  if (!force && !STRIPE_EVENT_REPLAYABLE_STATUSES.has(existing.status) && existing.status !== "processing") {
    return { claimed: false, busy: true, record: existing };
  }
  if (force && !STRIPE_EVENT_REPLAYABLE_STATUSES.has(existing.status) && !(existing.status === "processing" && (!existing.lockedUntil || new Date(existing.lockedUntil).getTime() <= nowDate.getTime()))) {
    return { claimed: false, duplicate: STRIPE_EVENT_DUPLICATE_STATUSES.has(existing.status), busy: !STRIPE_EVENT_DUPLICATE_STATUSES.has(existing.status), record: existing };
  }

  const claimed = await eventModel.findOneAndUpdate(
    {
      _id: existing._id,
      status: existing.status,
      ...(existing.status === "processing"
        ? { $or: [{ lockedUntil: null }, { lockedUntil: { $lte: nowDate } }] }
        : {}),
    },
    {
      $set: {
        type: event.type,
        status: "processing",
        lockedUntil: leaseUntil,
        leaseToken,
        lastError: null,
        processedAt: null,
      },
      $inc: { attempts: 1 },
    },
    { new: true }
  );

  if (!claimed) {
    return { claimed: false, busy: true, record: existing };
  }

  return { claimed: true, record: claimed, leaseToken };
}

async function markStripeEvent({
  eventModel = StripeEvent,
  eventId,
  leaseToken = null,
  status,
  bookingId = null,
  sessionId = null,
  lastError = null,
  processedAt = null,
}) {
  const filter = { eventId };
  if (leaseToken) {
    filter.status = "processing";
    filter.leaseToken = leaseToken;
  }
  const result = await eventModel.updateOne(filter, {
    $set: {
      status,
      bookingId,
      sessionId,
      lockedUntil: null,
      lastError,
      processedAt,
      ...(leaseToken ? { leaseToken: null } : {}),
    },
  });
  return result;
}

async function validateCheckoutSession({ session, bookingModel = Booking }) {
  const metadata = session.metadata || {};
  const bookingId = metadata.bookingId;
  const customerEmail =
    typeof metadata.customerEmail === "string"
      ? metadata.customerEmail.trim().toLowerCase()
      : "";

  if (!mongoose.isValidObjectId(bookingId) || !customerEmail) {
    return { ok: false, permanent: true, message: "Invalid payment metadata" };
  }

  const booking = await bookingModel.findById(bookingId);
  if (!booking) {
    return {
      ok: false,
      permanent: true,
      bookingId,
      message: "Booking not found",
    };
  }

  if (booking.customerEmail !== customerEmail) {
    return {
      ok: false,
      permanent: true,
      bookingId: booking._id,
      message: "Payment metadata mismatch",
    };
  }

  if (booking.status !== "completed") {
    return {
      ok: false,
      permanent: true,
      bookingId: booking._id,
      message: "Booking is not completed",
    };
  }

  if (booking.stripeSessionId && booking.stripeSessionId !== session.id) {
    return {
      ok: false,
      permanent: true,
      bookingId: booking._id,
      message: "Payment session mismatch",
    };
  }

  const expectedAmount = toCents(booking.finalAmount);
  if (expectedAmount === null) {
    return {
      ok: false,
      permanent: true,
      bookingId: booking._id,
      message: "Booking has an invalid payable amount",
    };
  }

  if (
    session.amount_total !== expectedAmount ||
    String(session.currency || "").toLowerCase() !== CURRENCY
  ) {
    return {
      ok: false,
      permanent: true,
      bookingId: booking._id,
      message: "Payment amount mismatch",
    };
  }

  return { ok: true, booking };
}

function validateExistingPaymentAgainstSession({ payment, session, booking }) {
  if (!payment) return { ok: true };
  if (payment.stripeSessionId !== session.id) {
    return { ok: false, message: "Payment session mismatch" };
  }
  if (String(payment.bookingId) !== String(booking._id)) {
    return { ok: false, message: "Payment booking mismatch" };
  }
  const expectedAmount = toCents(booking.finalAmount);
  const paymentAmount = toCents(payment.amount);
  if (expectedAmount === null || paymentAmount !== expectedAmount) {
    return { ok: false, message: "Payment amount mismatch" };
  }
  if (String(payment.currency || "").toLowerCase() !== CURRENCY) {
    return { ok: false, message: "Payment currency mismatch" };
  }
  const sessionTx = getStripeObjectId(session.payment_intent);
  if (payment.transactionId && sessionTx && payment.transactionId !== sessionTx) {
    return { ok: false, message: "Payment transaction mismatch" };
  }
  return { ok: true };
}

async function repairPaymentRecordFromSession({
  payment,
  session,
  booking,
  paymentModel,
  now = () => new Date(),
}) {
  const validation = validateExistingPaymentAgainstSession({ payment, session, booking });
  if (!validation.ok) return { ok: false, permanent: true, message: validation.message, payment };

  const sessionTx = getStripeObjectId(session.payment_intent);
  const set = {};
  if (!payment.transactionId && sessionTx) set.transactionId = sessionTx;
  // Repair obviously missing/invalid paidAt to Stripe-derived timestamp for consistency.
  if (payment.paymentStatus === PAID_STATUS) {
    const current = payment.paidAt ? new Date(payment.paidAt).getTime() : NaN;
    if (!Number.isFinite(current)) {
      set.paidAt = getPaymentPaidAt({ session, now });
    }
  }

  if (Object.keys(set).length === 0) return { ok: true, payment, repaired: false };

  const updated = await paymentModel.findOneAndUpdate(
    { _id: payment._id, stripeSessionId: session.id, bookingId: booking._id },
    { $set: set },
    { new: true }
  );
  return { ok: true, payment: updated || payment, repaired: Boolean(updated) };
}

async function ensurePaymentRecord({
  booking,
  session,
  paymentModel = Payment,
  stripe = null,
  now = () => new Date(),
}) {
  const transactionId = getStripeObjectId(session.payment_intent);
  let paymentIntent = null;
  if (!getStripeTimestampSeconds(session?.payment_intent) && transactionId && stripe?.paymentIntents?.retrieve) {
    try {
      paymentIntent = await stripe.paymentIntents.retrieve(transactionId);
    } catch {
      paymentIntent = null; // safe fallback to now()
    }
  }
  const paidAt = getPaymentPaidAt({ session, paymentIntent, now });

  try {
    const payment = await paymentModel.findOneAndUpdate(
      { bookingId: booking._id },
      {
        $setOnInsert: {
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
          paidAt,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    if (!payment) {
      return {
        ok: false,
        permanent: true,
        message: "Unable to persist payment record",
      };
    }

    const validation = validateExistingPaymentAgainstSession({ payment, session, booking });
    if (!validation.ok) {
      return { ok: false, permanent: true, message: validation.message, payment };
    }

    // If an existing record is missing tx id but Stripe session provides it, repair safely.
    if (!payment.transactionId && transactionId) {
      const repaired = await repairPaymentRecordFromSession({
        payment,
        session,
        booking,
        paymentModel,
        now,
      });
      return repaired;
    }

    return { ok: true, payment };
  } catch (error) {
    if (error && error.code === 11000) {
      const existing = await paymentModel.findOne({ bookingId: booking._id });
      if (!existing) {
        return { ok: false, permanent: true, message: "Duplicate payment conflict" };
      }
      const validation = validateExistingPaymentAgainstSession({ payment: existing, session, booking });
      if (!validation.ok) {
        return { ok: false, permanent: true, message: validation.message, payment: existing };
      }
      return await repairPaymentRecordFromSession({
        payment: existing,
        session,
        booking,
        paymentModel,
        now,
      });
    }
    throw error;
  }
}

async function markBookingPaid({ booking, bookingModel = Booking }) {
  const updated = await bookingModel.findOneAndUpdate(
    { _id: booking._id, paymentStatus: { $ne: REFUNDED_STATUS } },
    { $set: { paymentStatus: PAID_STATUS } },
    { new: true }
  );

  if (!updated) {
    const current = await bookingModel.findById(booking._id);
    if (current?.paymentStatus === REFUNDED_STATUS) {
      return {
        ok: false,
        permanent: true,
        message: "Booking payment was already refunded",
      };
    }
    return {
      ok: false,
      permanent: true,
      message: "Booking not found while confirming payment",
    };
  }

  if (updated.paymentStatus !== PAID_STATUS) {
    return {
      ok: false,
      permanent: false,
      message: "Booking payment status was not updated",
    };
  }

  return { ok: true, booking: updated };
}

async function markBookingRefunded({ booking, bookingModel = Booking }) {
  const updated = await bookingModel.findOneAndUpdate(
    { _id: booking._id },
    { $set: { paymentStatus: REFUNDED_STATUS } },
    { new: true }
  );

  if (!updated) {
    return {
      ok: false,
      permanent: true,
      message: "Booking not found while synchronizing refund",
    };
  }

  if (updated.paymentStatus !== REFUNDED_STATUS) {
    return {
      ok: false,
      permanent: false,
      message: "Booking refund status was not updated",
    };
  }

  return { ok: true, booking: updated };
}

function toReconciliationData({
  bookingId,
  session,
  payment = null,
  paymentStatus,
  reconciled,
  alreadyReconciled,
}) {
  return {
    bookingId: String(bookingId),
    paymentStatus,
    stripeSessionId: session?.id ?? null,
    stripeSessionStatus: session?.status ?? null,
    stripePaymentStatus: session?.payment_status ?? null,
    payment: payment
      ? {
          id: payment._id ? String(payment._id) : null,
          transactionId: payment.transactionId ?? null,
          amount: payment.amount,
          currency: payment.currency,
          paidAt: payment.paidAt ?? null,
        }
      : null,
    reconciled,
    alreadyReconciled,
  };
}

async function reconcileBookingPayment({
  bookingId,
  stripe,
  bookingModel = Booking,
  paymentModel = Payment,
  now = () => new Date(),
}) {
  const booking = await bookingModel.findById(bookingId);
  if (!booking) {
    return { status: 404, body: { ok: false, message: "Booking not found" } };
  }

  if (booking.status !== "completed") {
    return {
      status: 409,
      body: {
        ok: false,
        message: "Only completed bookings can be reconciled",
      },
    };
  }

  const existingPayment = await paymentModel.findOne({ bookingId: booking._id });
  const sessionId = booking.stripeSessionId || existingPayment?.stripeSessionId;
  if (!sessionId) {
    return {
      status: 409,
      body: {
        ok: false,
        message: "Booking has no Stripe checkout session to reconcile",
      },
    };
  }

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (error) {
    if (isStripeResourceMissing(error)) {
      return {
        status: 404,
        body: { ok: false, message: "Stripe checkout session not found" },
      };
    }
    throw error;
  }

  if (!session || session.id !== sessionId) {
    return {
      status: 404,
      body: { ok: false, message: "Stripe checkout session not found" },
    };
  }

  if (!isPaidCheckoutSession(session)) {
    return {
      status: 200,
      body: {
        ok: true,
        data: toReconciliationData({
          bookingId: booking._id,
          session,
          paymentStatus: booking.paymentStatus,
          reconciled: false,
          alreadyReconciled: false,
        }),
      },
    };
  }

  const validation = await validateCheckoutSession({ session, bookingModel });
  if (!validation.ok) {
    return {
      status: 409,
      body: { ok: false, message: validation.message },
    };
  }

  if (
    booking.paymentStatus === REFUNDED_STATUS ||
    existingPayment?.paymentStatus === REFUNDED_STATUS
  ) {
    let refundedBooking = booking;
    if (booking.paymentStatus !== REFUNDED_STATUS) {
      const refundResult = await markBookingRefunded({
        booking,
        bookingModel,
      });
      if (!refundResult.ok) {
        if (refundResult.permanent) {
          return {
            status: 409,
            body: { ok: false, message: refundResult.message },
          };
        }
        throw new Error(refundResult.message);
      }
      refundedBooking = refundResult.booking;
    }

    return {
      status: 200,
      body: {
        ok: true,
        data: toReconciliationData({
          bookingId: refundedBooking._id,
          session,
          payment: existingPayment,
          paymentStatus: REFUNDED_STATUS,
          reconciled: false,
          alreadyReconciled: true,
        }),
      },
    };
  }

  const alreadyReconciled = Boolean(
    booking.paymentStatus === PAID_STATUS &&
      existingPayment &&
      existingPayment.stripeSessionId === session.id
  );

  if (alreadyReconciled) {
    const repaired = await repairPaymentRecordFromSession({
      payment: existingPayment,
      session,
      booking,
      paymentModel,
      now,
    });
    if (!repaired.ok) {
      return { status: 409, body: { ok: false, message: repaired.message } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        data: toReconciliationData({
          bookingId: booking._id,
          session,
          payment: repaired.payment,
          paymentStatus: PAID_STATUS,
          reconciled: Boolean(repaired.repaired),
          alreadyReconciled: !repaired.repaired,
        }),
      },
    };
  }

  const existingValidation = validateExistingPaymentAgainstSession({
    payment: existingPayment,
    session,
    booking: validation.booking,
  });
  if (!existingValidation.ok) {
    return {
      status: 409,
      body: { ok: false, message: existingValidation.message },
    };
  }

  const paymentResult = await ensurePaymentRecord({
    booking: validation.booking,
    session,
    paymentModel,
    stripe,
    now,
  });

  if (!paymentResult.ok) {
    return {
      status: 409,
      body: { ok: false, message: paymentResult.message },
    };
  }

  const bookingResult = await markBookingPaid({
    booking: validation.booking,
    bookingModel,
  });

  if (!bookingResult.ok) {
    if (bookingResult.permanent) {
      return {
        status: 409,
        body: { ok: false, message: bookingResult.message },
      };
    }
    throw new Error(bookingResult.message);
  }

  return {
    status: 200,
    body: {
      ok: true,
      data: toReconciliationData({
        bookingId: booking._id,
        session,
        payment: paymentResult.payment,
        paymentStatus: PAID_STATUS,
        reconciled: true,
        alreadyReconciled: false,
      }),
    },
  };
}

async function reconcileBookingPaymentRequest(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.bookingId)) {
      return res.status(400).json({ ok: false, message: "Invalid booking id" });
    }

    const result = await reconcileBookingPayment({
      bookingId: req.params.bookingId,
      stripe: getStripe(),
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(normalizeStripeError(error));
  }
}

function toStripeEventRecord(record) {
  return {
    eventId: record.eventId,
    type: record.type,
    status: record.status,
    bookingId: record.bookingId ? String(record.bookingId) : null,
    sessionId: record.sessionId || null,
    attempts: record.attempts || 0,
    lastError: record.lastError || null,
    processedAt: record.processedAt || null,
    updatedAt: record.updatedAt || null,
    createdAt: record.createdAt || null,
  };
}

async function listStripeEventsRequest(req, res, next) {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const filter = {};
    if (status) {
      if (!["processing", "processed", "failed_retryable", "failed_permanent"].includes(status)) {
        return res.status(400).json({ ok: false, message: "Invalid status filter" });
      }
      filter.status = status;
    }
    const events = await StripeEvent.find(filter).sort({ updatedAt: -1, createdAt: -1 }).limit(100).lean();
    return res.json({ ok: true, data: events.map(toStripeEventRecord), meta: { total: events.length } });
  } catch (error) {
    return next(error);
  }
}

async function replayStripeEventRequest(req, res, next) {
  try {
    const eventId = typeof req.params.eventId === "string" ? req.params.eventId.trim() : "";
    if (!eventId) {
      return res.status(400).json({ ok: false, message: "eventId is required" });
    }

    const record = await StripeEvent.findOne({ eventId });
    if (!record) {
      return res.status(404).json({ ok: false, message: "Stripe event record not found" });
    }
    if (!STRIPE_EVENT_REPLAYABLE_STATUSES.has(record.status)) {
      return res.status(409).json({ ok: false, message: "Only retryable failed Stripe events can be replayed" });
    }

    const stripe = getStripe();
    let event;
    try {
      event = await stripe.events.retrieve(eventId);
    } catch (error) {
      if (isStripeResourceMissing(error)) {
        return res.status(404).json({ ok: false, message: "Stripe event not found" });
      }
      throw error;
    }

    const result = await processStripeEvent({ event, stripe, force: true });
    if (result.outcome === "busy") {
      return res.status(409).json({ ok: false, message: "Stripe event is currently being processed" });
    }

    const updated = await StripeEvent.findOne({ eventId }).lean();
    return res.json({
      ok: true,
      data: {
        replayed: true,
        outcome: result.outcome,
        event: updated ? toStripeEventRecord(updated) : null,
      },
    });
  } catch (error) {
    return next(normalizeStripeError(error));
  }
}

async function handleCheckoutSessionExpired({
  event,
  eventModel,
  bookingModel,
  now,
  leaseToken = null,
}) {
  const session = event.data?.object;
  if (!session || typeof session !== "object" || Array.isArray(session)) {
    const message = "Invalid payment event";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  if (!session.id || session.status !== CHECKOUT_SESSION_EXPIRED) {
    const message = "Invalid expired checkout session";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      sessionId: session.id || null,
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  const validation = await validateCheckoutSession({ session, bookingModel });
  if (!validation.ok) {
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      bookingId: validation.bookingId || null,
      sessionId: session.id,
      lastError: validation.message,
      processedAt: now(),
    });
    return { outcome: "permanent", message: validation.message };
  }

  const booking = validation.booking;
  if (booking.stripeSessionId !== session.id) {
    const message = "Payment session mismatch";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      bookingId: booking._id,
      sessionId: session.id,
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  if (booking.paymentStatus === EXPIRED_STATUS) {
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "processed",
      bookingId: booking._id,
      sessionId: session.id,
      processedAt: now(),
    });
    return { outcome: "ignored", message: "Checkout session already expired" };
  }

  if (
    booking.paymentStatus === PAID_STATUS ||
    booking.paymentStatus === REFUNDED_STATUS
  ) {
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "processed",
      bookingId: booking._id,
      sessionId: session.id,
      processedAt: now(),
    });
    return { outcome: "ignored", message: "Payment is already finalized" };
  }

  const updated = await bookingModel.findOneAndUpdate(
    {
      _id: booking._id,
      stripeSessionId: session.id,
      paymentStatus: { $in: ["unpaid", FAILED_STATUS] },
    },
    {
      $set: {
        paymentStatus: EXPIRED_STATUS,
        "checkoutLock.token": null,
        "checkoutLock.expiresAt": null,
      },
    },
    { new: true }
  );

  if (!updated) {
    const current = await bookingModel.findById(booking._id);
    if (!current) {
      const message = "Booking not found while expiring checkout";
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "failed_permanent",
        bookingId: booking._id,
        sessionId: session.id,
        lastError: message,
        processedAt: now(),
      });
      return { outcome: "permanent", message };
    }

    if (
      current.paymentStatus === PAID_STATUS ||
      current.paymentStatus === REFUNDED_STATUS ||
      current.paymentStatus === EXPIRED_STATUS ||
      current.stripeSessionId !== session.id
    ) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        bookingId: booking._id,
        sessionId: session.id,
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Checkout state already changed" };
    }

    throw new Error("Booking payment status was not expired");
  }

  await markStripeEvent({
    eventModel,
    eventId: event.id,
    leaseToken,
    status: "processed",
    bookingId: booking._id,
    sessionId: session.id,
    processedAt: now(),
  });
  return { outcome: "processed" };
}

async function handlePaymentIntentFailed({
  event,
  eventModel,
  bookingModel,
  now,
  leaseToken = null,
}) {
  const intent = event.data?.object;
  if (!intent || typeof intent !== "object" || Array.isArray(intent)) {
    const message = "Invalid payment event";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  const metadata = intent.metadata || {};
  const bookingId = metadata.bookingId;
  const customerEmail = getMetadataEmail(metadata);
  const checkoutAttemptId = getMetadataString(metadata, "checkoutAttemptId");
  if (!intent.id || !mongoose.isValidObjectId(bookingId) || !customerEmail) {
    const message = "Invalid payment metadata";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  const booking = await bookingModel.findById(bookingId);
  if (!booking) {
    const message = "Booking not found";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      bookingId,
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  if (booking.customerEmail !== customerEmail) {
    const message = "Payment metadata mismatch";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      bookingId: booking._id,
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  if (booking.status !== "completed") {
    const message = "Booking is not completed";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      bookingId: booking._id,
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  const expectedAmount = toCents(booking.finalAmount);
  if (
    expectedAmount === null ||
    intent.amount !== expectedAmount ||
    String(intent.currency || "").toLowerCase() !== CURRENCY
  ) {
    const message = "Payment amount mismatch";
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_permanent",
      bookingId: booking._id,
      lastError: message,
      processedAt: now(),
    });
    return { outcome: "permanent", message };
  }

  if (checkoutAttemptId && booking.checkoutAttemptId) {
    if (booking.checkoutAttemptId !== checkoutAttemptId) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        bookingId: booking._id,
        lastError: "Stale checkout attempt",
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Stale checkout attempt" };
    }
  } else if (checkoutAttemptId && !booking.checkoutAttemptId && booking.stripeSessionId) {
    // Booking moved to a newer flow/session without attempt id; avoid applying stale failure.
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "processed",
      bookingId: booking._id,
      lastError: "Stale checkout attempt",
      processedAt: now(),
    });
    return { outcome: "ignored", message: "Stale checkout attempt" };
  }

  if (booking.paymentStatus === FAILED_STATUS) {
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "processed",
      bookingId: booking._id,
      processedAt: now(),
    });
    return { outcome: "ignored", message: "Payment already failed" };
  }

  if (
    booking.paymentStatus === PAID_STATUS ||
    booking.paymentStatus === REFUNDED_STATUS ||
    booking.paymentStatus === EXPIRED_STATUS
  ) {
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "processed",
      bookingId: booking._id,
      processedAt: now(),
    });
    return { outcome: "ignored", message: "Payment is already finalized" };
  }

  const updateFilter = { _id: booking._id, paymentStatus: "unpaid" };
  if (checkoutAttemptId) {
    updateFilter.checkoutAttemptId = checkoutAttemptId;
  }

  const updated = await bookingModel.findOneAndUpdate(
    updateFilter,
    { $set: { paymentStatus: FAILED_STATUS } },
    { new: true }
  );

  if (!updated) {
    const current = await bookingModel.findById(booking._id);
    if (!current) {
      throw new Error("Booking payment status was not marked failed");
    }
    if (
      checkoutAttemptId &&
      current.checkoutAttemptId &&
      current.checkoutAttemptId !== checkoutAttemptId
    ) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        bookingId: booking._id,
        lastError: "Stale checkout attempt",
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Stale checkout attempt" };
    }
    if (
      current.paymentStatus === PAID_STATUS ||
      current.paymentStatus === REFUNDED_STATUS ||
      current.paymentStatus === EXPIRED_STATUS ||
      current.paymentStatus === FAILED_STATUS
    ) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        bookingId: booking._id,
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Payment state already changed" };
    }
    throw new Error("Booking payment status was not marked failed");
  }

  await markStripeEvent({
    eventModel,
    eventId: event.id,
    leaseToken,
    status: "processed",
    bookingId: booking._id,
    processedAt: now(),
  });
  return { outcome: "processed" };
}

async function createRecoveredRefundPayment({
  booking,
  sessionId,
  transactionId,
  currency,
  paymentModel,
}) {
  try {
    return await paymentModel.create({
      bookingId: booking._id,
      serviceTitle: booking.serviceTitle,
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      technicianName: booking.technicianName,
      technicianEmail: booking.technicianEmail,
      amount: booking.finalAmount,
      currency,
      transactionId: transactionId || null,
      stripeSessionId: sessionId,
      paymentStatus: REFUNDED_STATUS,
      paidAt: new Date(),
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return await paymentModel.findOne({ bookingId: booking._id });
    }
    throw error;
  }
}

async function resolveRefundContext({
  charge,
  paymentModel,
  bookingModel,
  stripe = null,
}) {
  const paymentIntentId = getStripeObjectId(charge.payment_intent);
  const metadata = charge.metadata || {};
  let metaBookingId = getMetadataString(metadata, "bookingId");
  let metaSessionId = getMetadataString(metadata, "checkoutSessionId");
  let metaCustomerEmail = getMetadataEmail(metadata);

  let payment = null;
  if (paymentIntentId) {
    payment = await paymentModel.findOne({ transactionId: paymentIntentId });
  }
  if (!payment && metaSessionId) {
    payment = await paymentModel.findOne({ stripeSessionId: metaSessionId });
  }
  if (!payment && mongoose.isValidObjectId(metaBookingId)) {
    payment = await paymentModel.findOne({ bookingId: metaBookingId });
  }

  // Safe recovery: fetch PI metadata when local records are missing.
  if (!payment && !metaBookingId && paymentIntentId && stripe && stripe.paymentIntents?.retrieve) {
    try {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      const intentMeta = intent?.metadata || {};
      metaBookingId = metaBookingId || getMetadataString(intentMeta, "bookingId");
      metaSessionId = metaSessionId || getMetadataString(intentMeta, "checkoutSessionId");
      metaCustomerEmail = metaCustomerEmail || getMetadataEmail(intentMeta);
      if (!payment && mongoose.isValidObjectId(metaBookingId)) {
        payment = await paymentModel.findOne({ bookingId: metaBookingId });
      }
    } catch {
      // ignore; caller may retry if still unresolved
    }
  }

  let booking = null;
  if (payment?.bookingId) {
    booking = await bookingModel.findById(payment.bookingId);
  }
  if (!booking && mongoose.isValidObjectId(metaBookingId)) {
    booking = await bookingModel.findById(metaBookingId);
  }
  if (!booking && metaSessionId) {
    booking = await bookingModel.findOne({ stripeSessionId: metaSessionId });
  }

  return {
    payment,
    booking,
    paymentIntentId,
    metaBookingId,
    metaSessionId,
    metaCustomerEmail,
  };
}

async function handleRefundEvent({
  event,
  eventModel,
  bookingModel,
  paymentModel,
  stripe = null,
  now,
  leaseToken = null,
}) {
  const object = event.data?.object;
  if (!object || typeof object !== "object" || Array.isArray(object)) {
    const message = "Invalid refund event";
    await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", lastError: message, processedAt: now() });
    return { outcome: "permanent", message };
  }

  // Normalize refund object vs charge.refunded payload.
  let refund = null;
  let chargeLike = null;
  if (event.type === "charge.refunded") {
    chargeLike = object;
  } else {
    refund = object;
  }

  // Only full-refund policy is supported. Pending/failed refunds must never mark refunded.
  if (refund) {
    const status = String(refund.status || "");
    if (status === "failed" || status === "canceled") {
      await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "processed", lastError: `Refund ${status}`, processedAt: now() });
      return { outcome: "ignored", message: `Refund ${status}` };
    }
    if (status !== "succeeded") {
      await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "processed", lastError: `Refund ${status || "pending"}`, processedAt: now() });
      return { outcome: "ignored", message: `Refund ${status || "pending"}` };
    }
    // refund.succeeded: require it to represent a full refund of the charge.
  }

  // For charge.refunded ensure full refund.
  if (chargeLike) {
    const fullRefund = Boolean(
      chargeLike.refunded === true &&
      Number.isSafeInteger(chargeLike.amount) &&
      Number.isSafeInteger(chargeLike.amount_refunded) &&
      chargeLike.amount_refunded === chargeLike.amount
    );
    if (!fullRefund) {
      const message = "Invalid or partial refund";
      await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", lastError: message, processedAt: now() });
      return { outcome: "permanent", message };
    }
  }

  // If we got a refund object, fetch/derive charge info for authoritative amount/currency/PI.
  let charge = chargeLike;
  if (!charge && refund) {
    const paymentIntentId = getStripeObjectId(refund.payment_intent);
    const chargeId = getStripeObjectId(refund.charge);
    if (chargeId && stripe?.charges?.retrieve) {
      try { charge = await stripe.charges.retrieve(chargeId); } catch { charge = null; }
    } else if (paymentIntentId && stripe?.paymentIntents?.retrieve) {
      // Fallback: retrieve PI latest charge when possible.
      try {
        const pi = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
        const lc = pi?.latest_charge;
        charge = (lc && typeof lc === "object") ? lc : null;
      } catch { charge = null; }
    }
    // Without authoritative charge totals we cannot safely confirm a FULL refund.
    if (!charge) {
      throw new Error("Refund charge totals unavailable");
    }
    // Enforce full-refund-only using charge totals.
    if (Number.isSafeInteger(charge.amount) && Number.isSafeInteger(charge.amount_refunded)) {
      if (charge.amount_refunded !== charge.amount) {
        const message = "Invalid or partial refund";
        await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", lastError: message, processedAt: now() });
        return { outcome: "permanent", message };
      }
    } else {
      throw new Error("Refund charge totals unavailable");
    }
    // Also ensure the refund object itself is for the full amount when totals are present.
    if (refund && Number.isSafeInteger(refund.amount) && Number.isSafeInteger(charge.amount) && refund.amount !== charge.amount) {
      const message = "Invalid or partial refund";
      await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", lastError: message, processedAt: now() });
      return { outcome: "permanent", message };
    }
  }

  const context = await resolveRefundContext({ charge, paymentModel, bookingModel, stripe });
  let { payment, booking } = context;
  const { paymentIntentId, metaSessionId, metaBookingId, metaCustomerEmail } = context;

  if (!payment && !booking) {
    throw new Error("Payment record not found for refund");
  }

  if (payment && booking && String(payment.bookingId) !== String(booking._id)) {
    const message = "Refund payment/booking mismatch";
    await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", bookingId: booking._id, sessionId: payment.stripeSessionId || metaSessionId || null, lastError: message, processedAt: now() });
    return { outcome: "permanent", message };
  }

  if (!payment && booking) {
    const sessionId = metaSessionId || booking.stripeSessionId;
    const expectedAmount = toCents(booking.finalAmount);
    const currency = String(charge.currency || "").toLowerCase();
    const bookingIdMatches = !metaBookingId || String(metaBookingId) === String(booking._id);
    const emailMatches = !metaCustomerEmail || metaCustomerEmail === booking.customerEmail;
    const sessionMatches = !metaSessionId || booking.stripeSessionId === metaSessionId;

    if (!sessionId || !bookingIdMatches || !emailMatches || !sessionMatches || expectedAmount === null || charge.amount !== expectedAmount || currency !== CURRENCY) {
      throw new Error("Payment record not found for refund");
    }

    payment = await createRecoveredRefundPayment({ booking, sessionId, transactionId: paymentIntentId, currency, paymentModel });
  }

  if (!booking && payment) {
    booking = await bookingModel.findById(payment.bookingId);
  }

  if (!booking) {
    const message = "Booking not found for refund";
    await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", sessionId: payment?.stripeSessionId || null, lastError: message, processedAt: now() });
    return { outcome: "permanent", message };
  }

  const expectedAmount = toCents(payment.amount);
  if (expectedAmount === null || charge.amount !== expectedAmount || String(charge.currency || "").toLowerCase() !== String(payment.currency || "").toLowerCase()) {
    const message = "Refund amount mismatch";
    await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", bookingId: booking._id, sessionId: payment.stripeSessionId || null, lastError: message, processedAt: now() });
    return { outcome: "permanent", message };
  }

  if (paymentIntentId && payment.transactionId && payment.transactionId !== paymentIntentId) {
    const message = "Refund payment intent mismatch";
    await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", bookingId: booking._id, sessionId: payment.stripeSessionId || null, lastError: message, processedAt: now() });
    return { outcome: "permanent", message };
  }

  if (!payment.transactionId && paymentIntentId) {
    const bound = await paymentModel.findOneAndUpdate(
      { _id: payment._id, transactionId: null },
      { $set: { transactionId: paymentIntentId } },
      { new: true }
    );
    if (bound) payment = bound;
    else {
      const current = await paymentModel.findOne({ _id: payment._id });
      if (current) payment = current;
    }
  }

  if (payment.paymentStatus === REFUNDED_STATUS && booking.paymentStatus === REFUNDED_STATUS) {
    await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "processed", bookingId: booking._id, sessionId: payment.stripeSessionId || null, processedAt: now() });
    return { outcome: "ignored", message: "Refund already processed" };
  }

  if (payment.paymentStatus !== REFUNDED_STATUS) {
    const updatedPayment = await paymentModel.findOneAndUpdate(
      { _id: payment._id, paymentStatus: { $ne: REFUNDED_STATUS } },
      { $set: { paymentStatus: REFUNDED_STATUS } },
      { new: true }
    );
    if (!updatedPayment) {
      const current = await paymentModel.findOne({ _id: payment._id });
      if (!current || current.paymentStatus !== REFUNDED_STATUS) {
        const message = "Unable to update payment for refund";
        await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", bookingId: booking._id, sessionId: payment.stripeSessionId || null, lastError: message, processedAt: now() });
        return { outcome: "permanent", message };
      }
      payment = current;
    } else {
      payment = updatedPayment;
    }
  }

  if (booking.paymentStatus !== REFUNDED_STATUS) {
    const refundResult = await markBookingRefunded({ booking, bookingModel });
    if (!refundResult.ok) {
      if (refundResult.permanent) {
        await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "failed_permanent", bookingId: booking._id, sessionId: payment.stripeSessionId || null, lastError: refundResult.message, processedAt: now() });
        return { outcome: "permanent", message: refundResult.message };
      }
      throw new Error(refundResult.message);
    }
  }

  await markStripeEvent({ eventModel, eventId: event.id, leaseToken, status: "processed", bookingId: booking._id, sessionId: payment.stripeSessionId || null, processedAt: now() });
  return { outcome: "processed" };
}

async function processStripeEvent({
  event,
  bookingModel = Booking,
  paymentModel = Payment,
  eventModel = StripeEvent,
  stripe = null,
  now = () => new Date(),
  force = false,
}) {
  const claim = await claimStripeEvent({ event, eventModel, now, force });

  if (claim.duplicate) {
    return { outcome: "duplicate" };
  }

  if (!claim.claimed) {
    return { outcome: "busy" };
  }

  const leaseToken = claim.leaseToken;

  try {
    if (event.type === "checkout.session.expired") {
      return await handleCheckoutSessionExpired({
        event,
        eventModel,
        bookingModel,
        now,
        leaseToken,
      });
    }

    if (event.type === "payment_intent.payment_failed") {
      return await handlePaymentIntentFailed({
        event,
        eventModel,
        bookingModel,
        now,
        leaseToken,
      });
    }

    if (event.type === "charge.refunded" || event.type === "refund.updated" || event.type === "refund.failed") {
      return await handleRefundEvent({
        event,
        eventModel,
        bookingModel,
        paymentModel,
        stripe,
        now,
        leaseToken,
      });
    }

    if (event.type !== "checkout.session.completed") {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        processedAt: now(),
      });
      return { outcome: "ignored" };
    }

    const session = event.data?.object;
    if (!session || typeof session !== "object" || !session.id) {
      const message = "Invalid payment event";
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "failed_permanent",
        lastError: message,
        processedAt: now(),
      });
      return { outcome: "permanent", message };
    }

    if (session.payment_status !== PAID_STATUS) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        sessionId: session.id,
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Session is not paid" };
    }

    const validation = await validateCheckoutSession({ session, bookingModel });
    if (!validation.ok) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "failed_permanent",
        bookingId: validation.bookingId || null,
        sessionId: session.id,
        lastError: validation.message,
        processedAt: now(),
      });
      return { outcome: "permanent", message: validation.message };
    }

    if (validation.booking.paymentStatus === REFUNDED_STATUS) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        bookingId: validation.booking._id,
        sessionId: session.id,
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Payment was already refunded" };
    }

    const paymentResult = await ensurePaymentRecord({
      booking: validation.booking,
      session,
      paymentModel,
      stripe,
      now,
    });

    if (!paymentResult.ok) {
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "failed_permanent",
        bookingId: validation.booking._id,
        sessionId: session.id,
        lastError: paymentResult.message,
        processedAt: now(),
      });
      return { outcome: "permanent", message: paymentResult.message };
    }

    if (paymentResult.payment.paymentStatus === REFUNDED_STATUS) {
      const refundResult = await markBookingRefunded({
        booking: validation.booking,
        bookingModel,
      });
      if (!refundResult.ok) {
        if (refundResult.permanent) {
          await markStripeEvent({
            eventModel,
            eventId: event.id,
            leaseToken,
            status: "failed_permanent",
            bookingId: validation.booking._id,
            sessionId: session.id,
            lastError: refundResult.message,
            processedAt: now(),
          });
          return { outcome: "permanent", message: refundResult.message };
        }
        throw new Error(refundResult.message);
      }

      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status: "processed",
        bookingId: validation.booking._id,
        sessionId: session.id,
        processedAt: now(),
      });
      return { outcome: "ignored", message: "Payment was already refunded" };
    }

    const bookingResult = await markBookingPaid({
      booking: validation.booking,
      bookingModel,
    });

    if (!bookingResult.ok) {
      const status = bookingResult.permanent
        ? "failed_permanent"
        : "failed_retryable";
      await markStripeEvent({
        eventModel,
        eventId: event.id,
        leaseToken,
        status,
        bookingId: validation.booking._id,
        sessionId: session.id,
        lastError: bookingResult.message,
        processedAt: bookingResult.permanent ? now() : null,
      });

      if (bookingResult.permanent) {
        return { outcome: "permanent", message: bookingResult.message };
      }
      throw new Error(bookingResult.message);
    }

    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "processed",
      bookingId: validation.booking._id,
      sessionId: session.id,
      processedAt: now(),
    });

    return { outcome: "processed" };
  } catch (error) {
    await markStripeEvent({
      eventModel,
      eventId: event.id,
      leaseToken,
      status: "failed_retryable",
      lastError: getEventErrorMessage(error),
      processedAt: null,
    }).catch(() => {});
    throw error;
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

    const result = await processStripeEvent({ event, stripe: getStripe() });

    if (result.outcome === "busy") {
      return res.status(503).json({
        ok: false,
        message: "Webhook is already being processed",
      });
    }

    if (result.outcome === "permanent") {
      console.error(
        `Stripe webhook event ${event.id} rejected permanently: ${result.message}`
      );
      return res.json({ ok: true, received: true, ignored: true });
    }

    if (result.outcome === "duplicate") {
      return res.json({ ok: true, received: true, duplicate: true });
    }

    return res.json({ ok: true, received: true });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createCheckoutSession,
  listMyPayments,
  listStripeEventsRequest,
  processStripeEvent,
  reconcileBookingPayment,
  reconcileBookingPaymentRequest,
  replayStripeEventRequest,
  startCheckoutSession,
  stripeWebhook,
};

