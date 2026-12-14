const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

function withEnv(patch, fn) {
  const prev = {};
  for (const [key, value] of Object.entries(patch)) {
    prev[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test("health returns diagnostics instead of a framework 500 when startup fails", async () => {
  await withEnv(
    {
      MONGODB_URI: "mongodb://x",
      CLIENT_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "secret",
      BETTER_AUTH_BASE_URL: "http://localhost:5000",
      BETTER_AUTH_TRUSTED_ORIGINS: undefined,
      STRIPE_SECRET_KEY: undefined,
      STRIPE_WEBHOOK_SECRET: undefined,
    },
    async () => {
      const bootstrapPath = require.resolve("../config/bootstrap");
      const dbPath = require.resolve("../config/db");
      const appPath = require.resolve("../app");
      const healthRoutesPath = require.resolve("../routes/healthRoutes");
      const originalBootstrap = require.cache[bootstrapPath];
      const originalDb = require.cache[dbPath];
      const originalApp = require.cache[appPath];
      const originalHealthRoutes = require.cache[healthRoutesPath];

      const startupError = Object.assign(new Error("startup failed"), {
        stage: "environment",
      });
      require.cache[bootstrapPath] = {
        id: bootstrapPath,
        filename: bootstrapPath,
        loaded: true,
        exports: { ensureReady: async () => { throw startupError; } },
      };
      require.cache[dbPath] = {
        id: dbPath,
        filename: dbPath,
        loaded: true,
        exports: {
          getDbState: () => ({ code: 0, label: "disconnected" }),
          getMongoDb: () => ({}),
          getMongoClient: () => ({}),
          connectDb: async () => ({ code: 1, label: "connected" }),
        },
      };

      delete require.cache[appPath];
      delete require.cache[healthRoutesPath];

      const app = require("../app");
      delete process.env.BETTER_AUTH_TRUSTED_ORIGINS;
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      const server = app.listen(0);
      await new Promise((resolve) => server.once("listening", resolve));
      const port = server.address().port;

      try {
        const response = await new Promise((resolve, reject) => {
          const req = http.request(
            {
              hostname: "127.0.0.1",
              port,
              path: "/api/health",
              method: "GET",
            },
            (res) => {
              let body = "";
              res.on("data", (chunk) => { body += chunk; });
              res.on("end", () => resolve({ status: res.statusCode, body }));
            }
          );
          req.on("error", reject);
          req.end();
        });

        assert.equal(response.status, 503);
        const payload = JSON.parse(response.body);
        assert.equal(payload.ok, false);
        assert.equal(payload.status, "degraded");
        assert.equal(payload.startup.stage, "environment");
        assert.deepEqual(payload.db, { code: 0, label: "disconnected" });
        assert.equal(payload.env.configured, false);
        assert.ok(payload.env.missing.includes("BETTER_AUTH_TRUSTED_ORIGINS"));
        assert.equal(payload.stripe.configured, false);
        assert.equal(response.body.includes("startup failed"), false);
      } finally {
        await new Promise((resolve) => server.close(resolve));
        if (originalBootstrap) require.cache[bootstrapPath] = originalBootstrap;
        else delete require.cache[bootstrapPath];
        if (originalDb) require.cache[dbPath] = originalDb;
        else delete require.cache[dbPath];
        if (originalApp) require.cache[appPath] = originalApp;
        else delete require.cache[appPath];
        if (originalHealthRoutes) require.cache[healthRoutesPath] = originalHealthRoutes;
        else delete require.cache[healthRoutesPath];
      }
    }
  );
});
