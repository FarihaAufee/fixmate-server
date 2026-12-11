const { betterAuth } = require("better-auth");
const { mongodbAdapter } = require("better-auth/adapters/mongodb");
const { getMongoDb, getMongoClient } = require("./db");
const { env } = require("./env");

const PUBLIC_SIGNUP_ROLES = new Set(["customer", "technician"]);

function normalizeSignupRole(value) {
  return typeof value === "string" && PUBLIC_SIGNUP_ROLES.has(value.toLowerCase())
    ? value.toLowerCase()
    : "customer";
}

let authInstance;

function getAuth() {
  if (!authInstance) {
    throw new Error("Auth is not initialized");
  }
  return authInstance;
}

function initAuth() {
  if (authInstance) return authInstance;

  const db = getMongoDb();
  const client = getMongoClient();

  authInstance = betterAuth({
    appName: "FixMate",
    baseURL: env.betterAuthBaseUrl,
    secret: env.betterAuthSecret,
    trustedOrigins: env.betterAuthTrustedOrigins,
    database: mongodbAdapter(db, { client }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: true,
          defaultValue: "customer",
          input: true,
        },
        phone: {
          type: "string",
          required: false,
          input: true,
        },
        area: {
          type: "string",
          required: false,
          input: true,
        },
        bio: {
          type: "string",
          required: false,
          input: true,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: {
              ...user,
              role: normalizeSignupRole(user.role),
            },
          }),
        },
        update: {
          before: async (data, context) => {
            const sessionRole = context?.context?.session?.user?.role;
            if (sessionRole) {
              return { data: { ...data, role: sessionRole } };
            }
            return { data };
          },
        },
      },
    },
  });

  return authInstance;
}

module.exports = { initAuth, getAuth, normalizeSignupRole, PUBLIC_SIGNUP_ROLES };
