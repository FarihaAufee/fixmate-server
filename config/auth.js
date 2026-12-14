const { getMongoDb, getMongoClient } = require("./db");
const { env } = require("./env");

let betterAuth;
let mongodbAdapter;
let betterAuthModulesPromise;

function loadBetterAuthModules() {
  if (!betterAuthModulesPromise) {
    betterAuthModulesPromise = Promise.all([
      import("better-auth"),
      import("better-auth/adapters/mongodb"),
    ]).then(([authModule, mongoAdapterModule]) => {
      betterAuth = authModule.betterAuth;
      mongodbAdapter = mongoAdapterModule.mongodbAdapter;
    });
  }
  return betterAuthModulesPromise;
}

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

async function initAuth(envConfig = env) {
  if (authInstance) return authInstance;

  await loadBetterAuthModules();

  const db = getMongoDb();
  const client = getMongoClient();

  const isSecureBaseUrl = envConfig.betterAuthBaseUrl.startsWith("https://");

  const socialProviders = {};
  if (envConfig.googleClientId && envConfig.googleClientSecret) {
    socialProviders.google = {
      clientId: envConfig.googleClientId,
      clientSecret: envConfig.googleClientSecret,
    };
  }

  const trustedSocialProviders = Object.keys(socialProviders);

  authInstance = betterAuth({
    appName: "FixMate",
    baseURL: envConfig.betterAuthBaseUrl,
    secret: envConfig.betterAuthSecret,
    trustedOrigins: envConfig.betterAuthTrustedOrigins,
    socialProviders,
    advanced: isSecureBaseUrl
      ? {
          defaultCookieAttributes: {
            sameSite: "none",
            secure: true,
          },
        }
      : undefined,
    database: mongodbAdapter(db, { client }),
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: trustedSocialProviders,
        allowDifferentEmails: false,
        requireLocalEmailVerified: true,
      },
    },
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
