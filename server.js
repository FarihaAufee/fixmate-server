const app = require("./app");
const { validateEnv } = require("./config/env");
const { connectDb } = require("./config/db");
const { initAuth } = require("./config/auth");

async function start() {
  const env = validateEnv();

  const dbState = await connectDb(env.mongodbUri);
  console.log(`MongoDB connection state: ${dbState.label}`);

  await initAuth();
  console.log("Auth initialized");

  const server = app.listen({ port: env.port, exclusive: true }, () => {
    setImmediate(() => {
      if (server.listening) {
        console.log(`FixMate server listening on port ${env.port} (${env.nodeEnv})`);
      }
    });
  });

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `Port ${env.port} is already in use. Stop the other server before starting FixMate.`
      );
    } else {
      console.error("HTTP server failed to start:", error.message);
    }
    process.exit(1);
  });

  const shutdown = (signal) => {
    console.log(`${signal} received. Shutting down...`);
    server.close(() => process.exit(0));
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start().catch((error) => {
  console.error("Server startup failed:", error.message);
  process.exit(1);
});
