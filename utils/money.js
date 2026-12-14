function toCents(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  const normalized = Number(value.toFixed(2));
  if (!Number.isFinite(normalized) || normalized <= 0 || normalized !== value) {
    return null;
  }

  const cents = Math.round(normalized * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return null;
  }

  return cents;
}

module.exports = { toCents };
