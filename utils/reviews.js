const REVIEW_STATUSES = ["pending", "approved", "rejected"];
const REVIEW_MIN_LENGTH = 3;
const REVIEW_MAX_LENGTH = 1000;
const FALLBACK_DISPLAY_NAME = "Verified customer";

function isPlainRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseReviewInput(body) {
  const input = isPlainRecord(body) ? body : {};
  const errors = [];
  const values = {};

  if (
    typeof input.rating !== "number" ||
    !Number.isInteger(input.rating) ||
    input.rating < 1 ||
    input.rating > 5
  ) {
    errors.push("rating must be an integer between 1 and 5");
  } else {
    values.rating = input.rating;
  }

  if (typeof input.review !== "string") {
    errors.push(`review must be at least ${REVIEW_MIN_LENGTH} characters`);
  } else {
    const text = input.review.trim();
    if (text.length < REVIEW_MIN_LENGTH) {
      errors.push(`review must be at least ${REVIEW_MIN_LENGTH} characters`);
    } else if (text.length > REVIEW_MAX_LENGTH) {
      errors.push(`review must be at most ${REVIEW_MAX_LENGTH} characters`);
    } else {
      values.review = text;
    }
  }

  return { values, errors };
}

function sanitizeDisplayName(value) {
  if (typeof value !== "string") return FALLBACK_DISPLAY_NAME;

  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("@")) return FALLBACK_DISPLAY_NAME;

  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return FALLBACK_DISPLAY_NAME;

  const first = parts[0].slice(0, 40);
  if (parts.length === 1) return first;

  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return lastInitial ? `${first} ${lastInitial}.` : first;
}

function toBookingReview(review) {
  if (!review || typeof review.rating !== "number") return null;

  return {
    rating: review.rating,
    review: typeof review.text === "string" ? review.text : "",
    status: REVIEW_STATUSES.includes(review.status) ? review.status : "pending",
    submittedAt: review.submittedAt ?? null,
    moderatedAt: review.moderatedAt ?? null,
  };
}

function toPublicTestimonial(doc) {
  const review = doc.review;

  return {
    id: doc._id.toString(),
    name: sanitizeDisplayName(doc.customerName),
    role: "Verified customer",
    location: null,
    rating: review.rating,
    review: review.text,
    initials: null,
  };
}

function toAdminReview(doc) {
  const review = doc.review;

  return {
    id: doc._id.toString(),
    bookingId: doc._id.toString(),
    serviceTitle: doc.serviceTitle,
    category: doc.category,
    customerName: doc.customerName,
    rating: review.rating,
    review: review.text,
    status: review.status,
    submittedAt: review.submittedAt ?? null,
    moderatedAt: review.moderatedAt ?? null,
    createdAt: doc.createdAt ?? null,
  };
}

module.exports = {
  REVIEW_STATUSES,
  REVIEW_MIN_LENGTH,
  REVIEW_MAX_LENGTH,
  FALLBACK_DISPLAY_NAME,
  parseReviewInput,
  sanitizeDisplayName,
  toBookingReview,
  toPublicTestimonial,
  toAdminReview,
};
