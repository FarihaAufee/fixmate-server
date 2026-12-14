const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Stripe = require("stripe");

function withEnv(patch, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(patch)) { prev[k]=process.env[k]; if(v===undefined) delete process.env[k]; else process.env[k]=v; }
  return Promise.resolve()
    .then(fn)
    .finally(() => { for (const [k,v] of Object.entries(prev)) { if(v===undefined) delete process.env[k]; else process.env[k]=v; } });
}

test("webhook endpoint verifies Stripe signature and requires raw body", async () => {
  await withEnv({
    STRIPE_SECRET_KEY: "sk_test_123",
    STRIPE_WEBHOOK_SECRET: "whsec_test_123",
    MONGODB_URI: "mongodb://127.0.0.1:27017/fixmate_test",
    CLIENT_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "secretsecretsecretsecret",
    BETTER_AUTH_BASE_URL: "http://localhost:5000",
    BETTER_AUTH_TRUSTED_ORIGINS: "http://localhost:3000",
  }, async () => {
    // Stub bootstrap/DB so app can load without real Mongo.
    const bootstrapPath = require.resolve("../config/bootstrap");
    const dbPath = require.resolve("../config/db");
    const authPath = require.resolve("../config/auth");
    const origBootstrap = require.cache[bootstrapPath];
    const origDb = require.cache[dbPath];
    const origAuth = require.cache[authPath];
    require.cache[bootstrapPath] = { id: bootstrapPath, filename: bootstrapPath, loaded: true, exports: { ensureReady: async () => ({ env: { nodeEnv: "test" }, dbState: { code: 1, label: "connected" }, auth: {} }) } };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getDbState: () => ({ code: 1, label: "connected" }), getMongoDb: () => ({}), getMongoClient: () => ({}) , connectDb: async()=>({code:1,label:"connected"}) } };
    require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { initAuth: async()=>({}), getAuth: ()=>({}) } };

    // Stub processStripeEvent to avoid DB usage; we assert signature/raw body handling.
    const controllerPath = require.resolve("../controllers/paymentController");
    delete require.cache[controllerPath];
    const appPath = require.resolve("../app");
    delete require.cache[appPath];
    const controller = require("../controllers/paymentController");
    const original = controller.processStripeEvent;
    // Monkeypatch by replacing exported function reference used inside module isn't possible; instead stub models used by processStripeEvent via cache.
    const StripeEventPath = require.resolve("../models/StripeEvent");
    const BookingPath = require.resolve("../models/Booking");
    const PaymentPath = require.resolve("../models/Payment");
    const origSE = require.cache[StripeEventPath]; const origB=require.cache[BookingPath]; const origP=require.cache[PaymentPath];
    const makeModel = (name) => { const m = function(){}; m.findOne=async()=>null; m.create=async(doc)=>({ ...doc, _id: name+"1"}); m.findOneAndUpdate=async()=>null; m.updateOne=async()=>({modifiedCount:0}); m.find=()=>({sort:()=>({limit:()=>({lean:async()=>[]})})}); return m; };
    require.cache[StripeEventPath] = { id: StripeEventPath, filename: StripeEventPath, loaded: true, exports: makeModel("evt") };
    require.cache[BookingPath] = { id: BookingPath, filename: BookingPath, loaded: true, exports: makeModel("booking") };
    require.cache[PaymentPath] = { id: PaymentPath, filename: PaymentPath, loaded: true, exports: makeModel("pay") };

    delete require.cache[controllerPath];
    delete require.cache[appPath];
    const app = require("../app");
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const port = server.address().port;

    try {
      const payload = JSON.stringify({ id: "evt_test_1", type: "checkout.session.completed", data: { object: { id: "cs_1" } } });
      const stripe = new Stripe("sk_test_123");
      const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_123" });

      // Valid signature + raw body should pass signature verification (then handler may return 200/500 depending on processing; but must NOT be 400 invalid signature).
      const res = await new Promise((resolve, reject) => {
        const req = http.request({ hostname: "127.0.0.1", port, path: "/api/payments/webhook", method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": signature, "Content-Length": Buffer.byteLength(payload) } }, (resp) => {
          let data=""; resp.on("data", (c)=> data+=c); resp.on("end", ()=> resolve({ status: resp.statusCode, body: data }));
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
      });
      assert.notEqual(res.status, 400, res.body);

      // Invalid signature must be rejected.
      const bad = await new Promise((resolve, reject) => {
        const req = http.request({ hostname: "127.0.0.1", port, path: "/api/payments/webhook", method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": "t=1,v1=bad", "Content-Length": Buffer.byteLength(payload) } }, (resp) => {
          let data=""; resp.on("data", (c)=> data+=c); resp.on("end", ()=> resolve({ status: resp.statusCode, body: data }));
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
      });
      assert.equal(bad.status, 400);
      assert.match(bad.body, /Invalid webhook signature/);
    } finally {
      await new Promise((r) => server.close(r));
      // restore caches
      if (origBootstrap) require.cache[bootstrapPath]=origBootstrap; else delete require.cache[bootstrapPath];
      if (origDb) require.cache[dbPath]=origDb; else delete require.cache[dbPath];
      if (origAuth) require.cache[authPath]=origAuth; else delete require.cache[authPath];
      if (origSE) require.cache[StripeEventPath]=origSE; else delete require.cache[StripeEventPath];
      if (origB) require.cache[BookingPath]=origB; else delete require.cache[BookingPath];
      if (origP) require.cache[PaymentPath]=origP; else delete require.cache[PaymentPath];
      delete require.cache[controllerPath];
      delete require.cache[appPath];
    }
  });
});
