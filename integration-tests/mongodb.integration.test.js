const { before, after, beforeEach, test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
  startMemoryMongo,
  clearCollections,
  stopMemoryMongo,
} = require("./helpers/mongo");
const Booking = require("../models/Booking");
const Payment = require("../models/Payment");
const StripeEvent = require("../models/StripeEvent");
const {
  processStripeEvent,
  startCheckoutSession,
  reconcileBookingPayment,
} = require("../controllers/paymentController");

const BOOKING_ID = "64b000000000000000000001";
const CUSTOMER_EMAIL = "customer@example.com";
const TECHNICIAN_EMAIL = "technician@example.com";
const NOW = new Date("2026-01-01T00:00:00.000Z");

function makeBooking(overrides = {}) {
  return {
    serviceId: new mongoose.Types.ObjectId(),
    serviceTitle: "Screen repair",
    serviceImage: "https://example.test/screen.png",
    category: "phone",
    basePrice: 20,
    technicianName: "Test Technician",
    technicianEmail: TECHNICIAN_EMAIL,
    customerName: "Test Customer",
    customerEmail: CUSTOMER_EMAIL,
    customerPhone: "123456789",
    address: "1 Test Street",
    preferredDate: new Date("2026-02-01T00:00:00.000Z"),
    problemDescription: "Broken screen",
    status: "completed",
    finalAmount: 25.5,
    paymentStatus: "unpaid",
    stripeSessionId: "cs_1",
    ...overrides,
  };
}

function makePayment(overrides = {}) {
  return {
    bookingId: new mongoose.Types.ObjectId(),
    serviceTitle: "Screen repair",
    customerName: "Test Customer",
    customerEmail: CUSTOMER_EMAIL,
    technicianName: "Test Technician",
    technicianEmail: TECHNICIAN_EMAIL,
    amount: 25.5,
    currency: "usd",
    transactionId: "pi_1",
    stripeSessionId: "cs_1",
    paymentStatus: "paid",
    paidAt: NOW,
    ...overrides,
  };
}

function checkoutCompletedEvent({ eventId = "evt_checkout_1", session = {} } = {}) {
  return {
    id: eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_1",
        status: "complete",
        payment_status: "paid",
        amount_total: 2550,
        currency: "usd",
        payment_intent: { id: "pi_1", created: 1700000100 },
        metadata: {
          bookingId: BOOKING_ID,
          customerEmail: CUSTOMER_EMAIL,
        },
        ...session,
      },
    },
  };
}

function refundedChargeEvent({ eventId = "evt_refund_1", charge = {} } = {}) {
  return {
    id: eventId,
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_1",
        payment_intent: "pi_1",
        refunded: true,
        amount: 2550,
        amount_refunded: 2550,
        currency: "usd",
        metadata: {
          bookingId: BOOKING_ID,
          customerEmail: CUSTOMER_EMAIL,
          checkoutSessionId: "cs_1",
        },
        ...charge,
      },
    },
  };
}

function paidCheckoutSession(overrides = {}) {
  return {
    id: "cs_1",
    status: "complete",
    payment_status: "paid",
    amount_total: 2550,
    currency: "usd",
    payment_intent: { id: "pi_1", created: 1700000100 },
    metadata: {
      bookingId: BOOKING_ID,
      customerEmail: CUSTOMER_EMAIL,
    },
    ...overrides,
  };
}

function stripeWithCheckoutSession(session) {
  return {
    checkout: {
      sessions: {
        async retrieve(sessionId) {
          assert.equal(sessionId, session.id);
          return structuredClone(session);
        },
      },
    },
  };
}

function findIndex(indexes, key) {
  const expected = JSON.stringify(key);
  return indexes.find((index) => JSON.stringify(index.key) === expected);
}

before(async () => {
  await startMemoryMongo();
  await Promise.all([Booking.init(), Payment.init(), StripeEvent.init()]);
});

beforeEach(async () => {
  await clearCollections();
});

after(async () => {
  await stopMemoryMongo();
});

test("MongoDB Memory Server builds the real unique indexes before tests use them", async () => {
  const [bookingIndexes, paymentIndexes, stripeEventIndexes] = await Promise.all([
    Booking.collection.indexes(),
    Payment.collection.indexes(),
    StripeEvent.collection.indexes(),
  ]);

  const activeBookingIndex = bookingIndexes.find(
    (index) => index.name === "unique_active_booking"
  );
  assert.ok(activeBookingIndex, "booking partial unique index is missing");
  assert.equal(activeBookingIndex.unique, true);
  assert.deepEqual(activeBookingIndex.key, {
    serviceId: 1,
    customerEmail: 1,
  });
  assert.deepEqual(
    activeBookingIndex.partialFilterExpression.status.$in,
    ["requested", "accepted", "in-progress"]
  );

  const paymentBookingIndex = findIndex(paymentIndexes, { bookingId: 1 });
  assert.ok(paymentBookingIndex, "payment bookingId index is missing");
  assert.equal(paymentBookingIndex.unique, true);

  const paymentSessionIndex = findIndex(paymentIndexes, { stripeSessionId: 1 });
  assert.ok(paymentSessionIndex, "payment stripeSessionId index is missing");
  assert.equal(paymentSessionIndex.unique, true);

  const stripeEventIndex = findIndex(stripeEventIndexes, { eventId: 1 });
  assert.ok(stripeEventIndex, "stripe event id index is missing");
  assert.equal(stripeEventIndex.unique, true);
});

test("real unique indexes reject duplicate payments, events, and active bookings", async () => {
  const bookingId = new mongoose.Types.ObjectId();
  await Payment.create(
    makePayment({ bookingId, stripeSessionId: "cs_unique_1" })
  );

  await assert.rejects(
    () =>
      Payment.create(
        makePayment({ bookingId, stripeSessionId: "cs_unique_2" })
      ),
    (error) => error.code === 11000
  );

  await assert.rejects(
    () =>
      Payment.create(
        makePayment({
          bookingId: new mongoose.Types.ObjectId(),
          stripeSessionId: "cs_unique_1",
        })
      ),
    (error) => error.code === 11000
  );

  await StripeEvent.create({
    eventId: "evt_unique",
    type: "checkout.session.completed",
  });
  await assert.rejects(
    () =>
      StripeEvent.create({
        eventId: "evt_unique",
        type: "checkout.session.completed",
      }),
    (error) => error.code === 11000
  );

  const serviceId = new mongoose.Types.ObjectId();
  await Booking.create(makeBooking({ serviceId, status: "requested" }));
  await assert.rejects(
    () => Booking.create(makeBooking({ serviceId, status: "requested" })),
    (error) => error.code === 11000
  );

  const completed = await Booking.create(
    makeBooking({ serviceId, status: "completed" })
  );
  assert.ok(completed._id);
});

test("duplicate webhook event IDs are applied exactly once against MongoDB", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "unpaid" })
  );
  const event = checkoutCompletedEvent();

  const first = await processStripeEvent({ event, now: () => NOW });
  const second = await processStripeEvent({ event, now: () => NOW });

  assert.equal(first.outcome, "processed");
  assert.equal(second.outcome, "duplicate");
  assert.equal(await Payment.countDocuments({ bookingId: booking._id }), 1);

  const record = await StripeEvent.findOne({ eventId: event.id }).lean();
  assert.equal(record.status, "processed");
  assert.equal(record.attempts, 1);

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.paymentStatus, "paid");
});

test("a second event for the same session reuses one persisted payment", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "unpaid" })
  );

  const first = await processStripeEvent({
    event: checkoutCompletedEvent({ eventId: "evt_session_a" }),
    now: () => NOW,
  });
  const second = await processStripeEvent({
    event: checkoutCompletedEvent({ eventId: "evt_session_b" }),
    now: () => NOW,
  });

  assert.equal(first.outcome, "processed");
  assert.equal(second.outcome, "processed");
  assert.equal(await Payment.countDocuments({ bookingId: booking._id }), 1);
  assert.equal(await StripeEvent.countDocuments(), 2);
});

test("checkout.session.completed persists the real payment fields and paid timestamp", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "unpaid" })
  );

  const result = await processStripeEvent({
    event: checkoutCompletedEvent(),
    now: () => NOW,
  });
  assert.equal(result.outcome, "processed");

  const payment = await Payment.findOne({ bookingId: booking._id }).lean();
  assert.ok(payment);
  assert.equal(payment.serviceTitle, booking.serviceTitle);
  assert.equal(payment.customerEmail, CUSTOMER_EMAIL);
  assert.equal(payment.amount, 25.5);
  assert.equal(payment.currency, "usd");
  assert.equal(payment.transactionId, "pi_1");
  assert.equal(payment.stripeSessionId, "cs_1");
  assert.equal(payment.paymentStatus, "paid");
  assert.equal(
    payment.paidAt.toISOString(),
    new Date(1700000100 * 1000).toISOString()
  );

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.paymentStatus, "paid");

  const eventRecord = await StripeEvent.findOne({
    eventId: "evt_checkout_1",
  }).lean();
  assert.equal(eventRecord.status, "processed");
  assert.equal(eventRecord.bookingId.toString(), booking._id.toString());
});

test("concurrent checkout claims allow only one Stripe session creation", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "unpaid" })
  );

  let signalCreateStarted;
  const createStarted = new Promise((resolve) => {
    signalCreateStarted = resolve;
  });
  let releaseCreate;
  const createReleased = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  const calls = { create: 0, retrieve: 0, expire: 0 };

  const stripe = {
    checkout: {
      sessions: {
        async create() {
          calls.create += 1;
          signalCreateStarted();
          await createReleased;
          return {
            id: "cs_concurrent",
            url: "https://checkout.stripe.test/cs_concurrent",
            amount_total: 2550,
            currency: "usd",
          };
        },
        async retrieve() {
          calls.retrieve += 1;
          return null;
        },
        async expire() {
          calls.expire += 1;
          return { status: "expired" };
        },
      },
    },
  };

  const firstAttempt = startCheckoutSession({
    bookingId: booking._id,
    customerEmail: CUSTOMER_EMAIL,
    stripe,
    now: () => NOW,
  });

  await createStarted;

  const secondAttempt = await startCheckoutSession({
    bookingId: booking._id,
    customerEmail: CUSTOMER_EMAIL,
    stripe,
    now: () => NOW,
  });

  assert.equal(secondAttempt.status, 409);
  assert.equal(
    secondAttempt.body.message,
    "Checkout is already in progress for this booking"
  );
  assert.equal(calls.create, 1);

  releaseCreate();
  const firstResult = await firstAttempt;

  assert.equal(firstResult.status, 201);
  assert.equal(firstResult.body.data.sessionId, "cs_concurrent");
  assert.equal(calls.create, 1);

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.stripeSessionId, "cs_concurrent");
  assert.equal(savedBooking.checkoutLock.token, null);
  assert.equal(savedBooking.checkoutLock.expiresAt, null);
});

test("charge.refunded updates both Payment and Booking in MongoDB", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "paid" })
  );
  await Payment.create(makePayment({ bookingId: booking._id }));

  const result = await processStripeEvent({
    event: refundedChargeEvent(),
    now: () => NOW,
  });

  assert.equal(result.outcome, "processed");

  const payment = await Payment.findOne({ bookingId: booking._id }).lean();
  assert.equal(payment.paymentStatus, "refunded");

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.paymentStatus, "refunded");

  const eventRecord = await StripeEvent.findOne({
    eventId: "evt_refund_1",
  }).lean();
  assert.equal(eventRecord.status, "processed");
});

test("duplicate and partial refunds do not corrupt real payment state", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "paid" })
  );
  await Payment.create(makePayment({ bookingId: booking._id }));

  const first = await processStripeEvent({
    event: refundedChargeEvent({ eventId: "evt_refund_a" }),
    now: () => NOW,
  });
  assert.equal(first.outcome, "processed");

  const duplicate = await processStripeEvent({
    event: refundedChargeEvent({ eventId: "evt_refund_b" }),
    now: () => NOW,
  });
  assert.equal(duplicate.outcome, "ignored");
  assert.equal(duplicate.message, "Refund already processed");

  const partial = await processStripeEvent({
    event: refundedChargeEvent({
      eventId: "evt_refund_partial",
      charge: { refunded: false, amount_refunded: 1000 },
    }),
    now: () => NOW,
  });
  assert.equal(partial.outcome, "permanent");
  assert.equal(partial.message, "Invalid or partial refund");

  const payment = await Payment.findOne({ bookingId: booking._id }).lean();
  assert.equal(payment.paymentStatus, "refunded");

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.paymentStatus, "refunded");

  const partialRecord = await StripeEvent.findOne({
    eventId: "evt_refund_partial",
  }).lean();
  assert.equal(partialRecord.status, "failed_permanent");
});

test("payment reconciliation persists a Payment and is idempotent in MongoDB", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "unpaid" })
  );
  const stripe = stripeWithCheckoutSession(paidCheckoutSession());

  const first = await reconcileBookingPayment({
    bookingId: booking._id,
    stripe,
    now: () => NOW,
  });

  assert.equal(first.status, 200);
  assert.equal(first.body.data.paymentStatus, "paid");
  assert.equal(first.body.data.reconciled, true);
  assert.equal(first.body.data.alreadyReconciled, false);
  assert.equal(first.body.data.payment.transactionId, "pi_1");
  assert.equal(await Payment.countDocuments({ bookingId: booking._id }), 1);

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.paymentStatus, "paid");

  const second = await reconcileBookingPayment({
    bookingId: booking._id,
    stripe,
    now: () => NOW,
  });

  assert.equal(second.status, 200);
  assert.equal(second.body.data.paymentStatus, "paid");
  assert.equal(second.body.data.reconciled, false);
  assert.equal(second.body.data.alreadyReconciled, true);
  assert.equal(await Payment.countDocuments({ bookingId: booking._id }), 1);
});

test("reconciliation never reverses a refunded payment", async () => {
  const booking = await Booking.create(
    makeBooking({ _id: BOOKING_ID, paymentStatus: "refunded" })
  );
  await Payment.create(
    makePayment({
      bookingId: booking._id,
      paymentStatus: "refunded",
    })
  );

  const result = await reconcileBookingPayment({
    bookingId: booking._id,
    stripe: stripeWithCheckoutSession(paidCheckoutSession()),
    now: () => NOW,
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.data.paymentStatus, "refunded");
  assert.equal(result.body.data.reconciled, false);
  assert.equal(result.body.data.alreadyReconciled, true);

  const payment = await Payment.findOne({ bookingId: booking._id }).lean();
  assert.equal(payment.paymentStatus, "refunded");

  const savedBooking = await Booking.findById(booking._id).lean();
  assert.equal(savedBooking.paymentStatus, "refunded");
});
