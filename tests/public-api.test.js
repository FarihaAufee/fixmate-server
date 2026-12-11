const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { buildPlatformStats } = require("../controllers/publicController");
const {
  parseReviewInput,
  sanitizeDisplayName,
  toPublicTestimonial,
} = require("../utils/reviews");

test("buildPlatformStats returns actual aggregate counts with safe defaults", () => {
  const stats = buildPlatformStats({
    userRows: [
      { _id: "customer", count: 12 },
      { _id: "technician", count: 5 },
      { _id: "admin", count: 2 },
    ],
    bookingRows: [{ count: 7 }],
    serviceRows: [{ count: 9 }],
  });

  assert.deepEqual(stats, {
    customers: 12,
    technicians: 5,
    completedBookings: 7,
    approvedServices: 9,
  });

  assert.deepEqual(
    buildPlatformStats({ userRows: [], bookingRows: [], serviceRows: [] }),
    { customers: 0, technicians: 0, completedBookings: 0, approvedServices: 0 }
  );
});

test("review input requires rating 1-5 and non-empty bounded text", () => {
  assert.deepEqual(parseReviewInput({ rating: 5, review: "Great work" }), {
    values: { rating: 5, review: "Great work" },
    errors: [],
  });

  const bad = parseReviewInput({ rating: 6, review: "  " });
  assert.equal(bad.values.rating, undefined);
  assert.ok(bad.errors.some((e) => e.includes("rating")));
  assert.ok(bad.errors.some((e) => e.includes("review")));
});

test("public testimonials expose safe display names only", () => {
  assert.equal(sanitizeDisplayName("Jane Doe"), "Jane D.");
  assert.equal(sanitizeDisplayName("single"), "single");
  assert.equal(sanitizeDisplayName("test@example.com"), "Verified customer");
  assert.equal(sanitizeDisplayName(""), "Verified customer");

  const testimonial = toPublicTestimonial({
    _id: { toString: () => "booking1" },
    customerName: "Jane Doe",
    review: { rating: 4, text: "Solid service" },
  });

  assert.deepEqual(testimonial, {
    id: "booking1",
    name: "Jane D.",
    role: "Verified customer",
    location: null,
    rating: 4,
    review: "Solid service",
    initials: null,
  });
  assert.equal("customerEmail" in testimonial, false);
  assert.equal("phone" in testimonial, false);
});

test("public stats and review routes are wired", () => {
  const configRoutes = fs.readFileSync(
    path.join(__dirname, "..", "routes", "configRoutes.js"),
    "utf8"
  );
  const bookingRoutes = fs.readFileSync(
    path.join(__dirname, "..", "routes", "bookingRoutes.js"),
    "utf8"
  );
  const adminRoutes = fs.readFileSync(
    path.join(__dirname, "..", "routes", "adminRoutes.js"),
    "utf8"
  );
  const bookingController = fs.readFileSync(
    path.join(__dirname, "..", "controllers", "bookingController.js"),
    "utf8"
  );

  assert.match(configRoutes, /router\.get\("\/stats", getPlatformStats\)/);
  assert.match(configRoutes, /router\.get\("\/testimonials", listPublicTestimonials\)/);
  assert.match(bookingRoutes, /router\.post\("\/:id\/review", requireAuth, requireRole\("customer"\), submitBookingReview\)/);
  assert.match(adminRoutes, /router\.get\("\/reviews", listReviews\)/);
  assert.match(adminRoutes, /router\.patch\("\/reviews\/:id\/approve", approveReview\)/);
  assert.match(bookingController, /status !== "completed"/);
  assert.match(bookingController, /A review has already been submitted for this booking/);
  assert.match(bookingController, /review: null/);
});
