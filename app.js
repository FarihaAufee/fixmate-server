const express = require("express");
const cors = require("cors");
const { env } = require("./config/env");
const { ensureReady } = require("./config/bootstrap");
const { getAuth } = require("./config/auth");
const healthRoutes = require("./routes/healthRoutes");
const configRoutes = require("./routes/configRoutes");
const profileRoutes = require("./routes/profileRoutes");
const serviceRoutes = require("./routes/serviceRoutes");
const bookingRoutes = require("./routes/bookingRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const adminRoutes = require("./routes/adminRoutes");
const uploadRoutes = require("./routes/uploadRoutes");
const { stripeWebhook } = require("./controllers/paymentController");
const { notFound } = require("./middleware/notFound");
const { errorHandler } = require("./middleware/errorHandler");

const app = express();

app.disable("x-powered-by");
app.use(
  cors({
    origin: env.clientUrl,
    credentials: true,
  })
);

app.use("/api", healthRoutes);

app.use((req, res, next) => {
  ensureReady()
    .then(() => next())
    .catch(next);
});

let authNodeHandlerPromise;

function getAuthNodeHandler() {
  if (!authNodeHandlerPromise) {
    authNodeHandlerPromise = import("better-auth/node")
      .then(({ toNodeHandler }) => toNodeHandler(getAuth()))
      .catch((error) => {
        authNodeHandlerPromise = undefined;
        throw error;
      });
  }
  return authNodeHandlerPromise;
}

app.all("/api/auth/*splat", async (req, res, next) => {
  try {
    const handler = await getAuthNodeHandler();
    return handler(req, res);
  } catch (error) {
    return next(error);
  }
});

app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhook
);

app.use(express.json({ limit: "1mb" }));

app.get("/", (_req, res) => {
  res.status(200).json({ ok: true, service: "fixmate-server" });
});

app.use("/api/config", configRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/services", serviceRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/uploads", uploadRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
