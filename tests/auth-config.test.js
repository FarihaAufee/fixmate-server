const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const authConfig = fs.readFileSync(
  path.join(__dirname, "..", "config", "auth.js"),
  "utf8"
);

test("Google account linking stays secure for matching verified emails", () => {
  assert.match(authConfig, /accountLinking:\s*\{/);
  assert.match(authConfig, /enabled:\s*true/);
  assert.match(authConfig, /trustedProviders:\s*trustedSocialProviders/);
  assert.match(authConfig, /allowDifferentEmails:\s*false/);
  assert.match(authConfig, /requireLocalEmailVerified:\s*true/);
  assert.doesNotMatch(authConfig, /requireLocalEmailVerified:\s*false/);
  assert.doesNotMatch(authConfig, /disableImplicitLinking:\s*true/);
});

test("email/password login remains enabled without a verification gate", () => {
  assert.match(authConfig, /emailAndPassword:\s*\{/);
  assert.match(authConfig, /enabled:\s*true/);
  assert.doesNotMatch(authConfig, /requireEmailVerification:\s*true/);
});
