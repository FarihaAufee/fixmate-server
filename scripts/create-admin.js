/* Controlled idempotent admin provisioning script.
 * Usage (set env vars in shell; do NOT hardcode secrets):
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_NAME=... node scripts/create-admin.js
 * Requires existing server env vars (MONGODB_URI, BETTER_AUTH_* etc.).
 * Existing accounts with the same email are safely updated, never duplicated.
 */
const { validateEnv } = require("../config/env");
const { connectDb } = require("../config/db");
const { initAuth } = require("../config/auth");

function required(name) {
  const value = process.env[name];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value.trim();
}

async function setCredentialPassword(ctx, userId, password) {
  const hashedPassword = await ctx.password.hash(password);
  const credential = await ctx.internalAdapter.findCredentialAccount(userId);

  if (credential) {
    await ctx.internalAdapter.updatePassword(userId, hashedPassword);
    return;
  }

  await ctx.internalAdapter.createAccount({
    userId,
    providerId: "credential",
    accountId: userId,
    password: hashedPassword,
  });
}

async function main() {
  const env = validateEnv();
  const email = required("ADMIN_EMAIL").toLowerCase();
  const password = required("ADMIN_PASSWORD");
  const name = required("ADMIN_NAME");

  await connectDb(env.mongodbUri);
  const auth = await initAuth();

  const ctx = await auth.$context;
  const existing = await ctx.internalAdapter.findUserByEmail(email);
  let userId;
  let action;

  if (existing?.user) {
    userId = existing.user.id;
    await ctx.internalAdapter.updateUser(userId, { name, role: "admin" });
    await setCredentialPassword(ctx, userId, password);
    action = "updated";
  } else {
    const result = await auth.api.signUpEmail({
      body: { name, email, password },
      asResponse: false,
    });

    userId = result?.user?.id;
    if (!userId) {
      throw new Error("Admin user creation failed");
    }

    await ctx.internalAdapter.updateUser(userId, { role: "admin" });
    action = "created";
  }

  const verified = await ctx.internalAdapter.findUserById(userId);
  if (!verified || verified.role !== "admin") {
    throw new Error("Admin role verification failed");
  }

  console.log(`Admin user ${action} (role=admin).`);
  process.exit(0);
}

main().catch((error) => {
  console.error("Admin provisioning failed:", error.message);
  process.exit(1);
});
