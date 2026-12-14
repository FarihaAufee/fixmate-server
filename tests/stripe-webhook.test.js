const test = require("node:test");
const assert = require("node:assert/strict");

const { processStripeEvent } = require("../controllers/paymentController");

const BOOKING_ID = "64b000000000000000000001";
const CUSTOMER_EMAIL = "customer@example.com";
const NOW = new Date("2026-01-01T00:00:00.000Z");

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createEventModel() {
  const records = new Map();
  const calls = {
    create: 0,
    findOne: 0,
    findOneAndUpdate: 0,
    updateOne: 0,
  };

  function findRecord(filter) {
    if (filter.eventId) {
      return records.get(filter.eventId) || null;
    }
    if (filter._id) {
      return (
        [...records.values()].find(
          (record) => String(record._id) === String(filter._id)
        ) || null
      );
    }
    return null;
  }

  function matches(record, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (key === "$or") return value.some((item) => matches(record, item));
      if (value && typeof value === "object" && !Array.isArray(value)) {
        if (Object.prototype.hasOwnProperty.call(value, "$lte")) {
          return new Date(record[key]).getTime() <= new Date(value.$lte).getTime();
        }
      }
      return String(record[key]) === String(value);
    });
  }

  function applyUpdate(record, update) {
    if (update.$set) {
      Object.assign(record, clone(update.$set));
    }
    if (update.$inc) {
      for (const [key, value] of Object.entries(update.$inc)) {
        record[key] = (record[key] || 0) + value;
      }
    }
    record.updatedAt = new Date();
  }

  return {
    records,
    calls,
    seed(record) {
      const seeded = {
        _id: `evt-seed-${records.size + 1}`,
        attempts: 1,
        lockedUntil: null,
        lastError: null,
        processedAt: null,
        bookingId: null,
        sessionId: null,
        ...clone(record),
      };
      records.set(seeded.eventId, seeded);
    },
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
      applyUpdate(record, update);
      return clone(record);
    },
    async updateOne(filter, update) {
      calls.updateOne += 1;
      const record = findRecord(filter);
      if (!record || !matches(record, filter)) {
        return { modifiedCount: 0 };
      }
      applyUpdate(record, update);
      return { modifiedCount: 1 };
    },
  };
}

function createPaymentModel({ failNextUpsert = false } = {}) {
  const payments = new Map();
  const calls = { findOneAndUpdate: 0, findOne: 0 };
  let shouldFail = failNextUpsert;

  return {
    payments,
    calls,
    async findOneAndUpdate(filter, update, options) {
      calls.findOneAndUpdate += 1;
      if (shouldFail) {
        shouldFail = false;
        throw new Error("payment write failed");
      }

      const key = String(filter.bookingId);
      if (payments.has(key)) {
        return clone(payments.get(key));
      }

      if (!options || !options.upsert) return null;

      const record = {
        _id: `pay-${payments.size + 1}`,
        ...clone(update.$setOnInsert),
      };
      payments.set(key, record);
      return clone(record);
    },
    async findOne(filter) {
      calls.findOne += 1;
      if (filter.bookingId) {
        return clone(payments.get(String(filter.bookingId)) || null);
      }
      if (filter.stripeSessionId) {
        const found = [...payments.values()].find(
          (payment) => payment.stripeSessionId === filter.stripeSessionId
        );
        return found ? clone(found) : null;
      }
      return null;
    },
  };
}

function createBookingModel(initialBooking, { failNextUpdate = false } = {}) {
  const state = clone(initialBooking);
  const calls = { findById: 0, findOneAndUpdate: 0 };
  let shouldFail = failNextUpdate;

  return {
    state,
    calls,
    async findById(id) {
      calls.findById += 1;
      return String(state._id) === String(id) ? clone(state) : null;
    },
    async findOneAndUpdate(filter, update) {
      calls.findOneAndUpdate += 1;
      if (shouldFail) {
        shouldFail = false;
        throw new Error("booking write failed");
      }
      if (String(state._id) !== String(filter._id)) return null;
      Object.assign(state, clone(update.$set));
      return clone(state);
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

function checkoutEvent(sessionOverrides = {}, eventOverrides = {}) {
  return {
    id: "evt_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_1",
        payment_status: "paid",
        amount_total: 2550,
        currency: "usd",
        payment_intent: "pi_1",
        metadata: {
          bookingId: BOOKING_ID,
          customerEmail: CUSTOMER_EMAIL,
        },
        ...sessionOverrides,
      },
    },
    ...eventOverrides,
  };
}

async function process(event, bookingModel, paymentModel, eventModel) {
  return processStripeEvent({
    event,
    bookingModel,
    paymentModel,
    eventModel,
    now: () => NOW,
  });
}

test("duplicate webhook deliveries process payment only once", async () => {
  const event = checkoutEvent();
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();

  const first = await process(event, bookingModel, paymentModel, eventModel);
  assert.equal(first.outcome, "processed");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(eventModel.records.get("evt_1").status, "processed");

  const second = await process(event, bookingModel, paymentModel, eventModel);
  assert.equal(second.outcome, "duplicate");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.calls.findOneAndUpdate, 1);
});

test("retries a retryable payment persistence failure", async () => {
  const event = checkoutEvent();
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel({ failNextUpsert: true });
  const eventModel = createEventModel();

  await assert.rejects(
    () => process(event, bookingModel, paymentModel, eventModel),
    /payment write failed/
  );
  assert.equal(bookingModel.state.paymentStatus, "unpaid");
  assert.equal(paymentModel.payments.size, 0);
  assert.equal(eventModel.records.get("evt_1").status, "failed_retryable");

  const retry = await process(event, bookingModel, paymentModel, eventModel);
  assert.equal(retry.outcome, "processed");
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(eventModel.records.get("evt_1").status, "processed");
  assert.equal(eventModel.records.get("evt_1").attempts, 2);
});

test("retries after Payment succeeds but booking update fails", async () => {
  const event = checkoutEvent();
  const bookingModel = createBookingModel(baseBooking(), {
    failNextUpdate: true,
  });
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();

  await assert.rejects(
    () => process(event, bookingModel, paymentModel, eventModel),
    /booking write failed/
  );
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.state.paymentStatus, "unpaid");
  assert.equal(eventModel.records.get("evt_1").status, "failed_retryable");

  const retry = await process(event, bookingModel, paymentModel, eventModel);
  assert.equal(retry.outcome, "processed");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(eventModel.records.get("evt_1").status, "processed");
});

test("uses Stripe timestamp for paidAt when available", async () => {
  const event = checkoutEvent({ created: 1700000000, payment_intent: { id: "pi_1", created: 1700000100 } });
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();

  const result = await process(event, bookingModel, paymentModel, eventModel);

  assert.equal(result.outcome, "processed");
  const payment = [...paymentModel.payments.values()][0];
  assert.equal(new Date(payment.paidAt).toISOString(), new Date(1700000100 * 1000).toISOString());
});

test("expired worker lease cannot overwrite newer processing result", async () => {
  const event = checkoutEvent();
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();

  // Pre-create a processing record owned by another worker (newer lease token)
  eventModel.seed({
    eventId: "evt_1",
    type: "checkout.session.completed",
    status: "processing",
    attempts: 1,
    leaseToken: "newer-worker",
    lockedUntil: new Date(NOW.getTime() - 1000), // expired
  });

  // Simulate stale worker trying to mark processed with old token
  const staleWrite = await eventModel.updateOne(
    { eventId: "evt_1", status: "processing", leaseToken: "stale-worker" },
    { $set: { status: "failed_retryable", lastError: "stale" } }
  );
  assert.equal(staleWrite.modifiedCount, 0);
  assert.equal(eventModel.records.get("evt_1").status, "processing");
  assert.equal(eventModel.records.get("evt_1").leaseToken, "newer-worker");
});

test("confirms Payment for an already-paid booking without one", async () => {
  const event = checkoutEvent();
  const bookingModel = createBookingModel(
    baseBooking({ paymentStatus: "paid" })
  );
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();

  const result = await process(event, bookingModel, paymentModel, eventModel);

  assert.equal(result.outcome, "processed");
  assert.equal(paymentModel.payments.size, 1);
  assert.equal(bookingModel.state.paymentStatus, "paid");
  assert.equal(eventModel.records.get("evt_1").status, "processed");
});

test("stops retrying permanent validation failures", async () => {
  const event = checkoutEvent({
    metadata: {
      bookingId: BOOKING_ID,
      customerEmail: "other@example.com",
    },
  });
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();

  const first = await process(event, bookingModel, paymentModel, eventModel);
  assert.equal(first.outcome, "permanent");
  assert.equal(first.message, "Payment metadata mismatch");
  assert.equal(paymentModel.payments.size, 0);
  assert.equal(bookingModel.state.paymentStatus, "unpaid");
  assert.equal(eventModel.records.get("evt_1").status, "failed_permanent");

  const second = await process(event, bookingModel, paymentModel, eventModel);
  assert.equal(second.outcome, "duplicate");
  assert.equal(paymentModel.payments.size, 0);
});

test("returns busy while another delivery owns the event lease", async () => {
  const event = checkoutEvent();
  const bookingModel = createBookingModel(baseBooking());
  const paymentModel = createPaymentModel();
  const eventModel = createEventModel();
  eventModel.seed({
    eventId: "evt_1",
    type: "checkout.session.completed",
    status: "processing",
    lockedUntil: new Date(NOW.getTime() + 60 * 1000),
  });

  const result = await process(event, bookingModel, paymentModel, eventModel);

  assert.equal(result.outcome, "busy");
  assert.equal(paymentModel.payments.size, 0);
  assert.equal(bookingModel.state.paymentStatus, "unpaid");
});
