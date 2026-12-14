const { validateEnv } = require("./env");
const { connectDb } = require("./db");
const { initAuth } = require("./auth");

let readyPromise;

function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      let stage = "environment";
      try {
        const env = validateEnv();
        stage = "database";
        const dbState = await connectDb(env.mongodbUri);
        stage = "auth";
        const auth = await initAuth(env);
        return { env, dbState, auth };
      } catch (error) {
        if (error && typeof error === "object" && !error.stage) {
          error.stage = stage;
        }
        throw error;
      }
    })().catch((error) => {
      readyPromise = undefined;
      throw error;
    });
  }
  return readyPromise;
}

module.exports = { ensureReady };
