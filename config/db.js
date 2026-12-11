const mongoose = require("mongoose");

const DB_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

function getDbState() {
  return {
    code: mongoose.connection.readyState,
    label: DB_STATES[mongoose.connection.readyState] || "unknown",
  };
}

async function connectDb(mongodbUri) {
  mongoose.connection.on("error", (error) => {
    console.error("MongoDB connection error:", error.message);
  });

  mongoose.connection.on("disconnected", () => {
    console.warn("MongoDB disconnected");
  });

  await mongoose.connect(mongodbUri, {
    serverSelectionTimeoutMS: 10000,
  });

  return getDbState();
}

function getMongoDb() {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("MongoDB connection is not ready");
  }
  return db;
}

function getMongoClient() {
  return mongoose.connection.getClient();
}

module.exports = { connectDb, getDbState, getMongoDb, getMongoClient };
