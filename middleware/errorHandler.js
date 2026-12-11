function errorHandler(err, _req, res, _next) {
  const statusCode = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
  const isServerError = statusCode >= 500;

  if (isServerError) {
    console.error(err);
  }

  res.status(statusCode).json({
    ok: false,
    message: isServerError ? "Internal server error" : err.message || "Request failed",
  });
}

module.exports = { errorHandler };
