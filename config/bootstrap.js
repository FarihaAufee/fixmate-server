const { validateEnv } = require("./env");
const { connectDb } = require("./db");
const { initAuth } = require("./auth");

let readyPromise;

function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const env = validateEnv();
      const dbState = await connectDb(env.mongodbUri);
      const auth = await initAuth();
      return { env, dbState, auth };
    })().catch((error) => {
      readyPromise = undefined;
      throw error;
    });
  }
  return readyPromise;
}

module.exports = { ensureReady };
