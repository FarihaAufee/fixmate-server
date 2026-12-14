const test = require("node:test");
const assert = require("node:assert/strict");

const { startCheckoutSession } = require("../controllers/paymentController");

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

    if (expected === null) {
      return actual === null || actual === undefined;
    }

    if (expected instanceof Date) {
      return new Date(actual).getTime() === expected.getTime();
    }

    if (
      expected &&
      typeof expected === "object" &&
      Object.prototype.hasOwnProperty.call(expected, "$lte")
    ) {
      return (
        actual !== null &&
        actual !== undefined &&
        new Date(actual).getTime() <= new Date(expected.$lte).getTime()
      );
    }

    if (
      expected &&
      typeof expected === "object" &&
      Object.prototype.hasOwnProperty.call(expected, "$in")
    ) {
      return expected.$in.some((item) => String(actual) === String(item));
    }

    if (
      expected &&
      typeof expected === "object" &&
      Object.prototype.hasOwnProperty.call(expected, "$ne")
    ) {
      return String(actual) !== String(expected.$ne);
    }

    return String(actual) === String(expected);
  });
}

function applyUpdate(document, update) {
  for (const [path, value] of Object.entries(update.$set || {})) {
    setPath(document, path, value);
  }
}

function createBookingModel(initialBooking) {
  const state = clone(initialBooking);
  const calls = { findById: 0, findOneAndUpdate: [], updateOne: [] };

  return {
    state,
    calls,
    async findById(id) {
      calls.findById += 1;
      return state && String(state._id) === String(id) ? clone(state) : null;
    },
    async findOneAndUpdate(filter, update) {
      calls.findOneAndUpdate.push({ filter: clone(filter), update: clone(update) });
      if (!state || !matches(state, filter)) return null;
      applyUpdate(state, update);
      return clone(state);
    },
    async updateOne(filter, update) {
      calls.updateOne.push({ filter: clone(filter), update: clone(update) });
      if (!state || !matches(state, filter)) return { modifiedCount: 0 };
      applyUpdate(state, update);
      return { modifiedCount: 1 };
    },
  };
}

function createStripe({ retrieved = null, expired = null, created = null } = {}) {
  const calls = { retrieve: [], expire: [], create: [] };

  return {
    calls,
    checkout: {
      sessions: {
        async retrieve(id) {
          calls.retrieve.push(id);
          if (retrieved instanceof Error) throw retrieved;
          return clone(retrieved);
        },
        async expire(id) {
          calls.expire.push(id);
          if (expired instanceof Error) throw expired;
          return clone(expired);
        },
        async create(params, options) {
          calls.create.push({ params: clone(params), options: clone(options) });
          if (created instanceof Error) throw created;
          return clone(created);
        },
      },
    },
  };
}

function baseBooking(overrides = {}) {
  return {
    _id: BOOKING_ID,
    serviceTitle: "Screen repair",
    customerEmail: CUSTOMER_EMAIL,
    status: "completed",
    paymentStatus: "unpaid",
    finalAmount: 25.5,
    stripeSessionId: null,
    checkoutAttemptId: null,
    checkoutLock: { token: null, expiresAt: null },
    ...overrides,
  };
}

async function start(booking, stripe, overrides = {}) {
  const bookingModel = overrides.bookingModel || createBookingModel(booking);
  let attempt = 0;
  const result = await startCheckoutSession({
    bookingId: BOOKING_ID,
    customerEmail: CUSTOMER_EMAIL,
    stripe,
    bookingModel,
    now: () => NOW,
    createLockToken: () => "lock-token",
    createAttemptId: () => `attempt-${++attempt}`,
    lockTtlMs: 60 * 1000,
    ...overrides,
  });
  return { result, bookingModel };
}

test("reuses a matching open session without creating another", async () => {
  const booking = baseBooking({ stripeSessionId: "cs_open" });
  const stripe = createStripe({
    retrieved: {
      id: "cs_open",
      status: "open",
      url: "https://checkout.stripe.test/cs_open",
      amount_total: 2550,
      currency: "usd",
    },
  });

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 200);
  assert.equal(result.body.data.sessionId, "cs_open");
  assert.equal(stripe.calls.create.length, 0);
  assert.equal(stripe.calls.expire.length, 0);
  assert.equal(bookingModel.state.stripeSessionId, "cs_open");
  assert.equal(bookingModel.state.checkoutLock.token, null);
});

test("expires an obsolete open session before creating its replacement", async () => {
  const booking = baseBooking({ stripeSessionId: "cs_old" });
  const stripe = createStripe({
    retrieved: {
      id: "cs_old",
      status: "open",
      url: "https://checkout.stripe.test/cs_old",
      amount_total: 1000,
      currency: "usd",
    },
    expired: { id: "cs_old", status: "expired" },
    created: {
      id: "cs_new",
      url: "https://checkout.stripe.test/cs_new",
      amount_total: 2550,
      currency: "usd",
    },
  });

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 201);
  assert.deepEqual(stripe.calls.expire, ["cs_old"]);
  assert.equal(stripe.calls.create.length, 1);
  assert.equal(
    stripe.calls.create[0].options.idempotencyKey,
    `fixmate-checkout-${BOOKING_ID}-attempt-1`
  );
  assert.equal(bookingModel.state.stripeSessionId, "cs_new");
  assert.equal(bookingModel.state.checkoutAttemptId, "attempt-1");
  assert.deepEqual(stripe.calls.create[0].params.metadata, {
    bookingId: BOOKING_ID,
    customerEmail: CUSTOMER_EMAIL,
    checkoutAttemptId: "attempt-1",
  });
  assert.deepEqual(
    stripe.calls.create[0].params.payment_intent_data.metadata,
    {
      bookingId: BOOKING_ID,
      customerEmail: CUSTOMER_EMAIL,
      checkoutAttemptId: "attempt-1",
    }
  );
  assert.equal(bookingModel.state.checkoutLock.token, null);
});

test("does not replace a completed session", async () => {
  const booking = baseBooking({ stripeSessionId: "cs_complete" });
  const stripe = createStripe({
    retrieved: {
      id: "cs_complete",
      status: "complete",
      url: null,
      amount_total: 2550,
      currency: "usd",
    },
  });

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Checkout session already completed");
  assert.equal(stripe.calls.expire.length, 0);
  assert.equal(stripe.calls.create.length, 0);
  assert.equal(bookingModel.state.stripeSessionId, "cs_complete");
});

test("does not replace a session that completes while being expired", async () => {
  const booking = baseBooking({ stripeSessionId: "cs_racing" });
  const stripe = createStripe({
    retrieved: {
      id: "cs_racing",
      status: "open",
      url: "https://checkout.stripe.test/cs_racing",
      amount_total: 1000,
      currency: "usd",
    },
    expired: { id: "cs_racing", status: "complete" },
  });

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Checkout session already completed");
  assert.equal(stripe.calls.create.length, 0);
  assert.equal(bookingModel.state.stripeSessionId, "cs_racing");
});

test("does not create a replacement when the old session cannot be expired", async () => {
  const booking = baseBooking({ stripeSessionId: "cs_stuck" });
  const stripe = createStripe({
    retrieved: {
      id: "cs_stuck",
      status: "open",
      url: "https://checkout.stripe.test/cs_stuck",
      amount_total: 1000,
      currency: "usd",
    },
    expired: new Error("expire failed"),
  });

  await assert.rejects(() => start(booking, stripe), /expire failed/);
  assert.equal(stripe.calls.create.length, 0);
});

test("rejects concurrent checkout attempts while the booking lock is active", async () => {
  const booking = baseBooking({
    checkoutLock: {
      token: "other-lock",
      expiresAt: new Date(NOW.getTime() + 60 * 1000),
    },
  });
  const stripe = createStripe();

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Checkout is already in progress for this booking");
  assert.equal(stripe.calls.create.length, 0);
  assert.equal(bookingModel.calls.updateOne.length, 0);
});

test("reclaims an expired checkout lock", async () => {
  const booking = baseBooking({
    checkoutLock: {
      token: "stale-lock",
      expiresAt: new Date(NOW.getTime() - 1000),
    },
  });
  const stripe = createStripe({
    created: {
      id: "cs_after_expiry",
      url: "https://checkout.stripe.test/cs_after_expiry",
      amount_total: 2550,
      currency: "usd",
    },
  });

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 201);
  assert.equal(stripe.calls.create.length, 1);
  assert.equal(bookingModel.state.stripeSessionId, "cs_after_expiry");
  assert.equal(bookingModel.state.checkoutLock.token, null);
});

test("reuses a persisted attempt id when retrying after a crash", async () => {
  const booking = baseBooking({ checkoutAttemptId: "attempt-existing" });
  const stripe = createStripe({
    created: {
      id: "cs_retry",
      url: "https://checkout.stripe.test/cs_retry",
      amount_total: 2550,
      currency: "usd",
    },
  });

  const { result } = await start(booking, stripe);

  assert.equal(result.status, 201);
  assert.equal(
    stripe.calls.create[0].options.idempotencyKey,
    `fixmate-checkout-${BOOKING_ID}-attempt-existing`
  );
});

test("rejects invalid amounts before taking a lock", async () => {
  const booking = baseBooking({ finalAmount: 10.999 });
  const stripe = createStripe();

  const { result, bookingModel } = await start(booking, stripe);

  assert.equal(result.status, 400);
  assert.equal(result.body.message, "Booking has an invalid payable amount");
  assert.equal(bookingModel.calls.findOneAndUpdate.length, 0);
  assert.equal(stripe.calls.create.length, 0);
});

test("preserves ownership, completed, and unpaid checks", async () => {
  const wrongOwner = await start(baseBooking(), createStripe(), {
    customerEmail: "other@example.com",
  });
  assert.equal(wrongOwner.result.status, 403);

  const notCompleted = await start(baseBooking({ status: "in-progress" }), createStripe());
  assert.equal(notCompleted.result.status, 409);

  const alreadyPaid = await start(
    baseBooking({ paymentStatus: "paid" }),
    createStripe()
  );
  assert.equal(alreadyPaid.result.status, 409);
});

test("allows retrying checkout after failed or expired payment statuses", async () => {
  for (const paymentStatus of ["failed", "expired"]) {
    const stripe = createStripe({
      created: {
        id: `cs_retry_${paymentStatus}`,
        url: `https://checkout.stripe.test/cs_retry_${paymentStatus}`,
        amount_total: 2550,
        currency: "usd",
      },
    });

    const { result, bookingModel } = await start(
      baseBooking({ paymentStatus }),
      stripe
    );

    assert.equal(result.status, 201);
    assert.equal(stripe.calls.create.length, 1);
    assert.equal(bookingModel.state.paymentStatus, "unpaid");
    assert.equal(
      bookingModel.state.stripeSessionId,
      `cs_retry_${paymentStatus}`
    );
  }
});

test("does not restart checkout for a refunded booking", async () => {
  const stripe = createStripe();
  const { result, bookingModel } = await start(
    baseBooking({ paymentStatus: "refunded" }),
    stripe
  );

  assert.equal(result.status, 409);
  assert.equal(stripe.calls.create.length, 0);
  assert.equal(bookingModel.state.paymentStatus, "refunded");
});
