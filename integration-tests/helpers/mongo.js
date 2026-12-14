const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

let memoryServer = null;
let connectedUri = null;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function findCachedBinaryVersion() {
  if (process.env.MONGOMS_VERSION) return process.env.MONGOMS_VERSION;
  if (process.env.MONGOMS_SYSTEM_BINARY) return undefined;

  const cacheDir =
    process.env.MONGOMS_DOWNLOAD_DIR ||
    path.join(os.homedir(), ".cache", "mongodb-binaries");

  let entries;
  try {
    entries = fs.readdirSync(cacheDir);
  } catch {
    return undefined;
  }

  const versions = entries
    .filter((name) => !name.endsWith(".md5"))
    .map((name) => name.match(/(\d+\.\d+\.\d+)(?:\.exe)?$/)?.[1])
    .filter(Boolean)
    .sort(compareVersions);

  return versions.length > 0 ? versions[versions.length - 1] : undefined;
}

async function startMemoryMongo() {
  if (memoryServer) return memoryServer;

  const version = findCachedBinaryVersion();
  memoryServer = await MongoMemoryServer.create({
    binary: version ? { version } : undefined,
  });

  connectedUri = memoryServer.getUri("fixmate_integration");
  const hostname = new URL(connectedUri).hostname;
  if (!LOCAL_HOSTS.has(hostname)) {
    await memoryServer.stop();
    memoryServer = null;
    connectedUri = null;
    throw new Error(
      `Refusing to run integration tests against non-local MongoDB host: ${hostname}`
    );
  }

  // Defensive isolation: any app module loaded by these tests sees the
  // ephemeral memory-server URI, never Atlas or a developer database.
  process.env.NODE_ENV = "test";
  process.env.MONGODB_URI = connectedUri;

  await mongoose.connect(connectedUri, { serverSelectionTimeoutMS: 15000 });
  return memoryServer;
}

async function clearCollections() {
  const collections = Object.values(mongoose.connection.collections);
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

async function stopMemoryMongo() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }

  connectedUri = null;
}

function getTestUri() {
  return connectedUri;
}

module.exports = {
  startMemoryMongo,
  clearCollections,
  stopMemoryMongo,
  getTestUri,
};
