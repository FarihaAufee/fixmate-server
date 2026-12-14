const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  reconcileBookingPayment,
} = require("../controllers/paymentController");
const {
  rejectClientPaymentUpdate,
} = require("../controllers/bookingController");
const { requireRole } = require("../middleware/auth");

const BOOKING_ID = "64b000000000000000000001";
const CUSTOMER_EMAIL = "customer@example.com";
const NOW = new Date("2026-01-01T00:00:00.000Z");

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createStripe({ session = null, retrieveError = null } = {}) {
  const calls = { retrieve: [] };
  return {
    calls,
    checkout: {
      sessions: {
        async retrieve(id) {
          calls.retrieve.push(id);
          if (retrieveError) throw retrieveError;
          return clone(session);
        },
      },
    },
  };
}

function createBookingModel(initialBooking) {
  const state = clone(initialBooking);
  const calls = { findById: 0, findOneAndUpdate: 0 };

  return {
    state,
    calls,
    async findById(id) {
      calls.findById += 1;
      return String(state._id) === String(id) ? clone(state) : null;
    },
    async findOneAndUpdate(filter, update) {
      calls.findOneAndUpdate += 1;
      if (String(state._id) !== String(filter._id)) return null;
      Object.assign(state, clone(update.$set));
      return clone(state);
    },
  };
}

function createPaymentModel() {
  const payments = new Map();
  const calls = { findOne: 0, findOneAndUpdate: 0 };

  function findMatch(filter) {
    return [...payments.values()].find((p) => {
      return Object.entries(filter).every(([k,v]) => String(p[k]) === String(v));
    }) || null;
  }

  return {
    payments,
    calls,
    async findOne(filter) {
      calls.findOne += 1;
      if (filter.bookingId) return clone(payments.get(String(filter.bookingId)) || null);
      return clone(findMatch(filter));
    },
    async findOneAndUpdate(filter, update, options) {
      calls.findOneAndUpdate += 1;
      const key = filter.bookingId ? String(filter.bookingId) : null;
      const existing = key ? payments.get(key) : findMatch(filter);
      if (existing) {
        if (update.$set) Object.assign(existing, clone(update.$set));
        return clone(existing);
      }
      if (!options || !options.upsert) return null;
      const payment = {
        _id: `payment-${payments.size + 1}`,
        ...clone(update.$setOnInsert),
      };
      payments.set(String(payment.bookingId), payment);
      return clone(payment);
    },
  };
}

function baseBooking(overrides = {}) {
  return {
    _id: BOOKING_ID,
    serviceTitle: "Screen repair",
    customerName: "Test Customer",
    customerEmail: CUSTOMER_EMAIL,
    technicianName: "Test Technician",
    technicianEmail: "technician@example.com",
    status: "completed",
    paymentStatus: "unpaid",
    finalAmount: 25.5,
    stripeSessionId: "cs_1",
    ...overrides,
  };
}

function checkoutSession(overrides = {}) {
  return {
    id: "cs_1",
    status: "complete",
    payment_status: "paid",
    amount_total: 2550,
    currency: "usd",
    payment_intent: "pi_1",
    metadata: {
      bookingId: BOOKING_ID,
      customerEmail: CUSTOMER_EMAIL,
    },
    ...overrides,
  };
}

async function reconcile({ booking, stripe, paymentModel }) {
  const bookingModel = createBookingModel(booking);
  const payments = paymentModel || createPaymentModel();
  const result = await reconcileBookingPayment({
    bookingId: BOOKING_ID,
    stripe,
    bookingModel,
    paymentModel: payments,
    now: () => NOW,
  });
  return { result, bookingModel, paymentModel: payments };
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("recovers a completed Stripe session when the webhook was missed", async () => {
  const stripe = createStripe({ session: checkoutSession() });

  const { result, bookingModel, paymentModel } = await reconcile({
    booking: baseBooking(),
    stripe,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.paymentStatus, "paid");
  assert.equal(result.body.data.reconciled, true);
  assert.equal(result.body.data.alreadyReconciled, false);
  assert.equal(result.body.data.payment.transactionId, "pi_1");
  assert.deepEqual(stripe.calls.retrieve, ["cs_1"]);
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(paymentModel.payments.size, 1);
});

test("does not update MongoDB when the Stripe session is invalid", async () => {
  const missing = new Error("No such checkout session");
  missing.code = "resource_missing";
  const stripe = createStripe({ retrieveError: missing });

  const { result, bookingModel, paymentModel } = await reconcile({
    booking: baseBooking(),
    stripe,
  });

  assert.equal(result.status, 404);
  assert.equal(result.body.message, "Stripe checkout session not found");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
  assert.equal(paymentModel.payments.size, 0);
});

test("does not mark a booking paid for an unpaid Stripe session", async () => {
  const stripe = createStripe({
    session: checkoutSession({
      status: "open",
      payment_status: "unpaid",
    }),
  });

  const { result, bookingModel, paymentModel } = await reconcile({
    booking: baseBooking(),
    stripe,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.reconciled, false);
  assert.equal(result.body.data.paymentStatus, "unpaid");
  assert.equal(result.body.data.stripePaymentStatus, "unpaid");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
  assert.equal(paymentModel.payments.size, 0);
});

test("duplicate reconciliation is idempotent", async () => {
  const stripe = createStripe({ session: checkoutSession() });
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();

  const first = await reconcileBookingPayment({
    bookingId: BOOKING_ID,
    stripe,
    bookingModel,
    paymentModel,
    now: () => NOW,
  });
  assert.equal(first.body.data.reconciled, true);
  assert.equal(paymentModel.payments.size, 1);

  const second = await reconcileBookingPayment({
    bookingId: BOOKING_ID,
    stripe,
    bookingModel,
    paymentModel,
    now: () => NOW,
  });

  assert.equal(second.status, 200);
  assert.equal(second.body.data.reconciled, false);
  assert.equal(second.body.data.alreadyReconciled, true);
  assert.equal(second.body.data.paymentStatus, "paid");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.calls.findOneAndUpdate, 1);
});

test("repairs a missing Payment record for an already-paid booking", async () => {
  const stripe = createStripe({ session: checkoutSession() });

  const { result, bookingModel, paymentModel } = await reconcile({
    booking: baseBooking({ paymentStatus: "paid" }),
    stripe,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.paymentStatus, "paid");
  assert.equal(result.body.data.reconciled, true);
  assert.equal(result.body.data.alreadyReconciled, false);
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(paymentModel.payments.size, 1);
});

test("repairs booking payment status when Payment already exists", async () => {
  const stripe = createStripe({ session: checkoutSession() });
  const paymentModel = createPaymentModel();
  paymentModel.payments.set(BOOKING_ID, {
    _id: "payment-existing",
    bookingId: BOOKING_ID,
    stripeSessionId: "cs_1",
    transactionId: "pi_1",
    amount: 25.5,
    currency: "usd",
    paymentStatus: "paid",
    paidAt: NOW,
  });

  const { result, bookingModel } = await reconcile({
    booking: baseBooking({ paymentStatus: "unpaid" }),
    stripe,
    paymentModel,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.paymentStatus, "paid");
  assert.equal(result.body.data.reconciled, true);
  assert.equal(result.body.data.alreadyReconciled, false);
  assert.equal(result.body.data.payment.id, "payment-existing");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(paymentModel.payments.size, 1);
});

test("rejects paid sessions whose details do not match the booking", async () => {
  const stripe = createStripe({
    session: checkoutSession({ amount_total: 1000 }),
  });

  const { result, bookingModel, paymentModel } = await reconcile({
    booking: baseBooking(),
    stripe,
  });

  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Payment amount mismatch");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
  assert.equal(paymentModel.payments.size, 0);
});

test("reconciliation does not reverse a refunded payment", async () => {
  const stripe = createStripe({ session: checkoutSession() });
  const paymentModel = createPaymentModel();
  paymentModel.payments.set(BOOKING_ID, {
    _id: "payment-refunded",
    bookingId: BOOKING_ID,
    stripeSessionId: "cs_1",
    transactionId: "pi_1",
    amount: 25.5,
    currency: "usd",
    paymentStatus: "refunded",
    paidAt: NOW,
  });

  const { result, bookingModel } = await reconcile({
    booking: baseBooking({ paymentStatus: "paid" }),
    stripe,
    paymentModel,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.paymentStatus, "refunded");
  assert.equal(result.body.data.reconciled, false);
  assert.equal(result.body.data.alreadyReconciled, true);
  assert.equal(bookingModel.state.paymentStatus, "refunded");
  assert.equal(
    paymentModel.payments.get(BOOKING_ID).paymentStatus,
    "refunded"
  );
});

test("reconciliation endpoint is admin-only", () => {
  const adminRoutes = fs.readFileSync(
    path.join(__dirname, "..", "routes", "adminRoutes.js"),
    "utf8"
  );

  assert.match(adminRoutes, /router\.use\(requireAuth, requireRole\("admin"\)\)/);
  assert.match(adminRoutes, /\/bookings\/:bookingId\/reconcile-payment/);
  assert.match(adminRoutes, /reconcileBookingPaymentRequest/);

  const customerRes = createRes();
  let customerNext = false;
  requireRole("admin")(
    { auth: { user: { role: "customer" } } },
    customerRes,
    () => {
      customerNext = true;
    }
  );
  assert.equal(customerRes.statusCode, 403);
  assert.equal(customerNext, false);

  let adminNext = false;
  requireRole("admin")(
    { auth: { user: { role: "admin" } } },
    createRes(),
    () => {
      adminNext = true;
    }
  );
  assert.equal(adminNext, true);
});

test("client booking updates cannot set paymentStatus", () => {
  const res = createRes();

  assert.equal(
    rejectClientPaymentUpdate(res, { paymentStatus: "paid" }),
    true
  );
  assert.equal(res.statusCode, 400);
  assert.equal(
    res.body.message,
    "paymentStatus cannot be updated through this endpoint"
  );
  assert.equal(rejectClientPaymentUpdate(createRes(), { status: "completed" }), false);
});


test("reconciliation validates existing Payment against Stripe session data", async () => {
  const stripe = createStripe({ session: checkoutSession({ payment_intent: "pi_other" }) });
  const paymentModel = createPaymentModel();
  paymentModel.payments.set(BOOKING_ID, {
    _id: "payment-existing",
    bookingId: BOOKING_ID,
    stripeSessionId: "cs_1",
    transactionId: "pi_1",
    amount: 25.5,
    currency: "usd",
    paymentStatus: "paid",
    paidAt: NOW,
  });

  const { result, bookingModel } = await reconcile({ booking: baseBooking({ paymentStatus: "paid" }), stripe, paymentModel });

  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Payment transaction mismatch");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
  assert.equal(paymentModel.payments.get(BOOKING_ID).transactionId, "pi_1");
});

test("reconciliation repairs missing tx id from authoritative Stripe session and keeps timestamp", async () => {
  const stripe = createStripe({ session: checkoutSession({ payment_intent: "pi_1", created: 1700000000 }) });
  const paymentModel = createPaymentModel();
  paymentModel.payments.set(BOOKING_ID, {
    _id: "payment-existing",
    bookingId: BOOKING_ID,
    stripeSessionId: "cs_1",
    transactionId: null,
    amount: 25.5,
    currency: "usd",
    paymentStatus: "paid",
    paidAt: NOW,
  });

  const { result } = await reconcile({ booking: baseBooking({ paymentStatus: "paid" }), stripe, paymentModel });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.reconciled, true);
  assert.equal(paymentModel.payments.get(BOOKING_ID).transactionId, "pi_1");
  assert.equal(new Date(paymentModel.payments.get(BOOKING_ID).paidAt).toISOString(), NOW.toISOString());
});

test("reconciliation rejects conflicting payment amount/currency/booking/session", async () => {
  const stripe = createStripe({ session: checkoutSession() });
  const paymentModel = createPaymentModel();
  paymentModel.payments.set(BOOKING_ID, {
    _id: "payment-existing",
    bookingId: BOOKING_ID,
    stripeSessionId: "cs_1",
    transactionId: "pi_1",
    amount: 10,
    currency: "usd",
    paymentStatus: "paid",
    paidAt: NOW,
  });
  const { result } = await reconcile({ booking: baseBooking({ paymentStatus: "paid" }), stripe, paymentModel });
  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Payment amount mismatch");
});
