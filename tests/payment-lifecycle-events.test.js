const test = require("node:test");
const assert = require("node:assert/strict");

const { processStripeEvent } = require("../controllers/paymentController");

const BOOKING_ID = "64b000000000000000000001";
const CUSTOMER_EMAIL = "customer@example.com";
const NOW = new Date("2026-01-01T00:00:00.000Z");

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function getPath(value, path) {
  return path
    .split(".")
    .reduce((current, key) => (current == null ? undefined : current[key]), value);
}

function setPath(target, path, value) {
  const keys = path.split(".");
  let current = target;
  for (let index = 0; index < keys.length - 1; index += 1) {
    if (current[keys[index]] == null || typeof current[keys[index]] !== "object") {
      current[keys[index]] = {};
    }
    current = current[keys[index]];
  }
  current[keys[keys.length - 1]] = value;
}

function matches(document, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") {
      return expected.some((item) => matches(document, item));
    }

    const actual = getPath(document, key);

    if (expected && typeof expected === "object") {
      if (Object.prototype.hasOwnProperty.call(expected, "$in")) {
        return expected.$in.some((item) => String(actual) === String(item));
      }
      if (Object.prototype.hasOwnProperty.call(expected, "$ne")) {
        return String(actual) !== String(expected.$ne);
      }
    }

    return String(actual) === String(expected);
  });
}

function applySet(target, update) {
  for (const [path, value] of Object.entries(update.$set || {})) {
    setPath(target, path, clone(value));
  }
}

function createEventModel() {
  const records = new Map();
  const calls = { create: 0, findOne: 0, findOneAndUpdate: 0, updateOne: 0 };

  function findRecord(filter) {
    if (filter.eventId) return records.get(filter.eventId) || null;
    if (filter._id) {
      return (
        [...records.values()].find(
          (record) => String(record._id) === String(filter._id)
        ) || null
      );
    }
    return null;
  }

  return {
    records,
    calls,
    async create(document) {
      calls.create += 1;
      if (records.has(document.eventId)) {
        const error = new Error("duplicate event");
        error.code = 11000;
        throw error;
      }
      const record = {
        _id: `evt-${records.size + 1}`,
        attempts: 0,
        lockedUntil: null,
        lastError: null,
        processedAt: null,
        bookingId: null,
        sessionId: null,
        ...clone(document),
      };
      records.set(record.eventId, record);
      return clone(record);
    },
    async findOne(filter) {
      calls.findOne += 1;
      return clone(findRecord(filter));
    },
    async findOneAndUpdate(filter, update) {
      calls.findOneAndUpdate += 1;
      const record = findRecord(filter);
      if (!record || !matches(record, filter)) return null;
      applySet(record, update);
      if (update.$inc) {
        for (const [key, value] of Object.entries(update.$inc)) {
          record[key] = (record[key] || 0) + value;
        }
      }
      record.updatedAt = new Date();
      return clone(record);
    },
    async updateOne(filter, update) {
      calls.updateOne += 1;
      const record = findRecord(filter);
      if (!record || !matches(record, filter)) {
        return { modifiedCount: 0 };
      }
      applySet(record, update);
      record.updatedAt = new Date();
      return { modifiedCount: 1 };
    },
  };
}

function createBookingModel(initialBooking) {
  const state = clone(initialBooking);
  const calls = { findById: 0, findOne: 0, findOneAndUpdate: 0, updates: [] };

  return {
    state,
    calls,
    async findById(id) {
      calls.findById += 1;
      return String(state._id) === String(id) ? clone(state) : null;
    },
    async findOne(filter) {
      calls.findOne += 1;
      return state && matches(state, filter) ? clone(state) : null;
    },
    async findOneAndUpdate(filter, update) {
      calls.findOneAndUpdate += 1;
      calls.updates.push({ filter: clone(filter), update: clone(update) });
      if (!matches(state, filter)) return null;
      applySet(state, update);
      return clone(state);
    },
  };
}

function createPaymentModel(initialPayments = []) {
  const payments = new Map();
  const calls = { findOne: 0, findOneAndUpdate: 0, create: 0 };

  for (const payment of initialPayments) {
    payments.set(String(payment._id), clone(payment));
  }

  function findMatch(filter) {
    return [...payments.values()].find((payment) => matches(payment, filter)) || null;
  }

  return {
    payments,
    calls,
    async findOne(filter) {
      calls.findOne += 1;
      const found = findMatch(filter);
      return found ? clone(found) : null;
    },
    async findOneAndUpdate(filter, update, options) {
      calls.findOneAndUpdate += 1;
      const existing = findMatch(filter);
      if (existing) {
        applySet(existing, update);
        return clone(existing);
      }
      if (!options || !options.upsert) return null;
      const created = {
        _id: `pay-${payments.size + 1}`,
        ...clone(update.$setOnInsert),
      };
      payments.set(String(created._id), created);
      return clone(created);
    },
    async create(document) {
      calls.create += 1;
      const bookingKey = String(document.bookingId);
      const duplicate = [...payments.values()].find(
        (p) => String(p.bookingId) === bookingKey
      );
      if (duplicate) {
        const error = new Error("duplicate payment");
        error.code = 11000;
        throw error;
      }
      const created = { _id: `pay-${payments.size + 1}`, ...clone(document) };
      payments.set(String(created._id), created);
      return clone(created);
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
    checkoutLock: { token: null, expiresAt: null },
    ...overrides,
  };
}

function paidPayment(overrides = {}) {
  return {
    _id: "pay-1",
    bookingId: BOOKING_ID,
    serviceTitle: "Screen repair",
    customerName: "Test Customer",
    customerEmail: CUSTOMER_EMAIL,
    technicianName: "Test Technician",
    technicianEmail: "technician@example.com",
    amount: 25.5,
    currency: "usd",
    transactionId: "pi_1",
    stripeSessionId: "cs_1",
    paymentStatus: "paid",
    paidAt: NOW,
    ...overrides,
  };
}

function expiredSession(overrides = {}) {
  return {
    id: "cs_1",
    status: "expired",
    payment_status: "unpaid",
    amount_total: 2550,
    currency: "usd",
    metadata: {
      bookingId: BOOKING_ID,
      customerEmail: CUSTOMER_EMAIL,
    },
    ...overrides,
  };
}

function failedIntent(overrides = {}) {
  return {
    id: "pi_1",
    status: "requires_payment_method",
    amount: 2550,
    currency: "usd",
    metadata: {
      bookingId: BOOKING_ID,
      customerEmail: CUSTOMER_EMAIL,
    },
    ...overrides,
  };
}

function refundedCharge(overrides = {}) {
  return {
    id: "ch_1",
    payment_intent: "pi_1",
    refunded: true,
    amount: 2550,
    amount_refunded: 2550,
    currency: "usd",
    ...overrides,
  };
}

function checkoutCompletedSession(overrides = {}) {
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

async function process(event, { bookingModel, paymentModel, eventModel }) {
  return processStripeEvent({
    event,
    bookingModel,
    paymentModel,
    eventModel,
    now: () => NOW,
  });
}

test("checkout.session.expired marks an unpaid booking expired", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({
      checkoutLock: {
        token: "stale-lock",
        expiresAt: new Date(NOW.getTime() + 60 * 1000),
      },
    })
  );
  const paymentModel = createPaymentModel();
  const event = {
    id: "evt_expired",
    type: "checkout.session.expired",
    data: { object: expiredSession() },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "processed");
  assert.equal(bookingModel.state.paymentStatus, "expired");
  assert.equal(bookingModel.state.checkoutLock.token, null);
  assert.equal(paymentModel.payments.size, 0);
  assert.equal(eventModel.records.get("evt_expired").status, "processed");
});

test("checkout.session.expired does not regress a paid booking", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = {
    id: "evt_expired_paid",
    type: "checkout.session.expired",
    data: { object: expiredSession() },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "ignored");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
  assert.equal(eventModel.records.get("evt_expired_paid").status, "processed");
});

test("payment_intent.payment_failed marks an unpaid booking failed", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const event = {
    id: "evt_failed",
    type: "payment_intent.payment_failed",
    data: { object: failedIntent() },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "processed");
  assert.equal(bookingModel.state.paymentStatus, "failed");
  assert.equal(paymentModel.payments.size, 0);
  assert.equal(eventModel.records.get("evt_failed").status, "processed");
});

test("payment_intent.payment_failed rejects amount mismatches", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const event = {
    id: "evt_failed_amount",
    type: "payment_intent.payment_failed",
    data: { object: failedIntent({ amount: 1000 }) },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "permanent");
  assert.equal(result.message, "Payment amount mismatch");
  assert.equal(bookingModel.state.paymentStatus, "unpaid");
  assert.equal(
    eventModel.records.get("evt_failed_amount").status,
    "failed_permanent"
  );
});

test("payment_intent.payment_failed does not regress a paid booking", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = {
    id: "evt_failed_paid",
    type: "payment_intent.payment_failed",
    data: { object: failedIntent() },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "ignored");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
});

test("stale payment_intent.payment_failed from older checkout does not mark newer attempt failed", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({
      paymentStatus: "unpaid",
      stripeSessionId: "cs_new",
      checkoutAttemptId: "attempt-new",
    })
  );
  const paymentModel = createPaymentModel();
  const event = {
    id: "evt_failed_stale",
    type: "payment_intent.payment_failed",
    data: {
      object: failedIntent({
        id: "pi_old",
        metadata: {
          bookingId: BOOKING_ID,
          customerEmail: CUSTOMER_EMAIL,
          checkoutAttemptId: "attempt-old",
        },
      }),
    },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "ignored");
  assert.equal(result.message, "Stale checkout attempt");
  assert.equal(bookingModel.state.paymentStatus, "unpaid");
  assert.equal(bookingModel.calls.findOneAndUpdate, 0);
  assert.equal(eventModel.records.get("evt_failed_stale").status, "processed");
});

test("charge.refunded synchronizes Payment and booking as refunded", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = {
    id: "evt_refund",
    type: "charge.refunded",
    data: { object: refundedCharge() },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "processed");
  assert.equal(bookingModel.state.paymentStatus, "refunded");
  assert.equal(
    paymentModel.payments.get("pay-1").paymentStatus,
    "refunded"
  );
  assert.equal(eventModel.records.get("evt_refund").status, "processed");
});

test("duplicate charge.refunded deliveries are idempotent", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel([paidPayment()]);

  const first = await process(
    {
      id: "evt_refund_1",
      type: "charge.refunded",
      data: { object: refundedCharge() },
    },
    { bookingModel, paymentModel, eventModel }
  );
  assert.equal(first.outcome, "processed");

  const second = await process(
    {
      id: "evt_refund_2",
      type: "charge.refunded",
      data: { object: refundedCharge() },
    },
    { bookingModel, paymentModel, eventModel }
  );

  assert.equal(second.outcome, "ignored");
  assert.equal(second.message, "Refund already processed");
  assert.equal(bookingModel.state.paymentStatus, "refunded");
  assert.equal(
    paymentModel.payments.get("pay-1").paymentStatus,
    "refunded"
  );
  assert.equal(bookingModel.calls.findOneAndUpdate, 1);
  assert.equal(paymentModel.calls.findOneAndUpdate, 1);
});

test("partial refunds are rejected without changing records", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = {
    id: "evt_partial_refund",
    type: "charge.refunded",
    data: {
      object: refundedCharge({
        refunded: false,
        amount_refunded: 1000,
      }),
    },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "permanent");
  assert.equal(result.message, "Invalid or partial refund");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(
    paymentModel.payments.get("pay-1").paymentStatus,
    "paid"
  );
  assert.equal(
    eventModel.records.get("evt_partial_refund").status,
    "failed_permanent"
  );
});

test("refund amount mismatches are rejected without changing records", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = {
    id: "evt_refund_mismatch",
    type: "charge.refunded",
    data: {
      object: refundedCharge({
        amount: 1000,
        amount_refunded: 1000,
      }),
    },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "permanent");
  assert.equal(result.message, "Refund amount mismatch");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(
    paymentModel.payments.get("pay-1").paymentStatus,
    "paid"
  );
});

test("refunds without a Payment record are retried when not safely recoverable", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid", stripeSessionId: null })
  );
  const paymentModel = createPaymentModel();
  const event = {
    id: "evt_refund_missing",
    type: "charge.refunded",
    data: { object: refundedCharge({ metadata: {} }) },
  };

  await assert.rejects(
    () => process(event, { bookingModel, paymentModel, eventModel }),
    /Payment record not found for refund/
  );

  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(
    eventModel.records.get("evt_refund_missing").status,
    "failed_retryable"
  );
});

test("recovers a refund when Payment is missing but charge/metadata matches booking", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid", stripeSessionId: "cs_1" })
  );
  const paymentModel = createPaymentModel();
  const event = {
    id: "evt_refund_recover",
    type: "charge.refunded",
    data: {
      object: refundedCharge({
        metadata: {
          bookingId: BOOKING_ID,
          customerEmail: CUSTOMER_EMAIL,
          checkoutSessionId: "cs_1",
        },
      }),
    },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "processed");
  assert.equal(bookingModel.state.paymentStatus, "refunded");
  assert.equal(paymentModel.payments.size, 1);
  const recovered = [...paymentModel.payments.values()][0];
  assert.equal(recovered.paymentStatus, "refunded");
  assert.equal(recovered.transactionId, "pi_1");
  assert.equal(recovered.stripeSessionId, "cs_1");
  assert.equal(eventModel.records.get("evt_refund_recover").status, "processed");
});

test("recovered refund is idempotent on duplicate delivery", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid", stripeSessionId: "cs_1" })
  );
  const paymentModel = createPaymentModel();
  const mkEvent = (id) => ({
    id,
    type: "charge.refunded",
    data: {
      object: refundedCharge({
        metadata: {
          bookingId: BOOKING_ID,
          customerEmail: CUSTOMER_EMAIL,
          checkoutSessionId: "cs_1",
        },
      }),
    },
  });

  const first = await process(mkEvent("evt_r1"), { bookingModel, paymentModel, eventModel });
  assert.equal(first.outcome, "processed");
  const second = await process(mkEvent("evt_r2"), { bookingModel, paymentModel, eventModel });
  assert.equal(second.outcome, "ignored");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.state.paymentStatus, "refunded");
});

test("late checkout completion does not reverse a refund", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "refunded" })
  );
  const paymentModel = createPaymentModel([
    paidPayment({ paymentStatus: "refunded" }),
  ]);
  const event = {
    id: "evt_late_completed",
    type: "checkout.session.completed",
    data: { object: checkoutCompletedSession() },
  };

  const result = await process(event, { bookingModel, paymentModel, eventModel });

  assert.equal(result.outcome, "ignored");
  assert.equal(result.message, "Payment was already refunded");
  assert.equal(bookingModel.state.paymentStatus, "refunded");
  assert.equal(
    paymentModel.payments.get("pay-1").paymentStatus,
    "refunded"
  );
});


test("refund.updated pending does not mark refunded and is ignored", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(baseBooking({ paymentStatus: "paid" }));
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = { id: "evt_refund_pending", type: "refund.updated", data: { object: { id: "re_1", status: "pending", amount: 2550, currency: "usd", payment_intent: "pi_1", charge: "ch_1", metadata: {} } } };
  const result = await process(event, { bookingModel, paymentModel, eventModel });
  assert.equal(result.outcome, "ignored");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(paymentModel.payments.get("pay-1").paymentStatus, "paid");
});

test("refund.failed does not mark refunded", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(baseBooking({ paymentStatus: "paid" }));
  const paymentModel = createPaymentModel([paidPayment()]);
  const event = { id: "evt_refund_failed", type: "refund.failed", data: { object: { id: "re_1", status: "failed", amount: 2550, currency: "usd", payment_intent: "pi_1", charge: "ch_1", metadata: {} } } };
  const result = await process(event, { bookingModel, paymentModel, eventModel });
  assert.equal(result.outcome, "ignored");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(paymentModel.payments.get("pay-1").paymentStatus, "paid");
});

test("refund.updated succeeded (full refund) marks refunded with authoritative charge totals", async () => {
  const eventModel = createEventModel();
  const bookingModel = createBookingModel(baseBooking({ paymentStatus: "paid" }));
  const paymentModel = createPaymentModel([paidPayment()]);
  const stripe = { charges: { retrieve: async () => ({ id: "ch_1", payment_intent: "pi_1", amount: 2550, amount_refunded: 2550, currency: "usd", refunded: true, metadata: { bookingId: BOOKING_ID } }) } };
  const event = { id: "evt_refund_succeeded", type: "refund.updated", data: { object: { id: "re_1", status: "succeeded", amount: 2550, currency: "usd", payment_intent: "pi_1", charge: "ch_1", metadata: {} } } };
  const result = await processStripeEvent({ event, bookingModel, paymentModel, eventModel, stripe, now: () => NOW });
  assert.equal(result.outcome, "processed");
  assert.equal(bookingModel.state.paymentStatus, "refunded");
  assert.equal(paymentModel.payments.get("pay-1").paymentStatus, "refunded");
});
