# FixMate Server

Express + MongoDB backend for FixMate.

## Setup
1. Copy .env.example to .env and set real values (never commit .env).
2. npm install
3. Dev: npm run dev / Prod: npm start
4. Check: npm run check

## Required env vars (names only)
PORT, NODE_ENV, MONGODB_URI, CLIENT_URL, BETTER_AUTH_SECRET, BETTER_AUTH_BASE_URL, BETTER_AUTH_TRUSTED_ORIGINS, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_SUCCESS_URL, STRIPE_CANCEL_URL, IMGBB_API_KEY

Optional: `USD_TO_BDT_RATE` (default `120`).

## Currency handling

- **USD is canonical.** Service `basePrice`, booking `baseAmount`/`finalAmount`, payment `amount`,
  admin revenue totals, and all Stripe Checkout sessions stay in USD. The server never rewrites
  stored monetary values.
- **BDT is display-only.** The client converts USD to BDT for display using the configured
  `USD_TO_BDT_RATE` (default `120` BDT per USD). This is a fixed application setting, **not a live
  exchange rate**. Keep it identical to the client's `NEXT_PUBLIC_USD_TO_BDT_RATE`.
- **Shared config endpoint.** `GET /api/config/currency` returns the configured, non-secret rate:
  `{ baseCurrency: "USD", displayCurrency: "BDT", stripeCurrency: "usd", usdToBdtRate, rateDescription }`.
- **Stripe stays USD.** Checkout `unit_amount` and webhook amount/currency validation remain in
  USD. Payment records store the original USD amount and `currency: "usd"`.
- **No double conversion.** The server does not convert amounts before saving or sending them to
  Stripe; only the client converts canonical USD values for display. Never feed a BDT-converted
  value back into checkout or webhook validation.

## Tests
- `npm test` runs the Node built-in test suite, including currency conversion and Stripe USD
  regression checks.

## Admin provisioning (server-side only)
Public signup cannot create admins. Controlled script (requires server env vars configured; fails if user exists):
- ADMIN_EMAIL=<email> ADMIN_PASSWORD=<password> ADMIN_NAME=<name> npm run create-admin
Never pass real secrets in code.

## Seed data (opt-in, idempotent)
- Run only with explicit confirmation: SEED_CONFIRM=YES npm run seed
- PowerShell: $env:SEED_CONFIRM='YES'; npm run seed
- Refuses without SEED_CONFIRM=YES.
- Never overwrites/deletes existing users/bookings/other data. Upserts by unique keys; skips existing.
- Creates seeded technicians/customer via BetterAuth (passwords hashed). New passwords printed once to stdout only.
- Creates approved+available services across required categories and bookings (requested/accepted/in-progress/completed/cancelled/rejected). Service images are placeholder URLs (no uploads).

## Notes
- Stripe webhook: POST /api/payments/webhook (raw body). Uses STRIPE_WEBHOOK_SECRET.
- ImgBB upload: POST /api/uploads/image (auth). Server reads IMGBB_API_KEY from env only.
