/* Opt-in idempotent seed script.
 * Usage:
 *   SEED_CONFIRM=YES npm run seed
 * Requires existing server env vars (MONGODB_URI, BETTER_AUTH_* etc.). Never reads .env directly.
 * - Does NOT overwrite/delete existing users/bookings/services.
 * - Upserts seeded records by unique keys; skips existing.
 * - Creates BetterAuth users (passwords hashed by BetterAuth). Passwords are random and printed once.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { validateEnv } = require("../config/env");
const { connectDb } = require("../config/db");
const { initAuth } = require("../config/auth");
const Service = require("../models/Service");
const Booking = require("../models/Booking");

const SEED_DOMAIN = "seed.fixmate.test";

function requireConfirm() {
  if (process.env.SEED_CONFIRM !== "YES") {
    throw new Error("Refused: set SEED_CONFIRM=YES to run seed script explicitly.");
  }
}

function randomPassword() {
  return `Seed!${crypto.randomBytes(9).toString("base64url")}!9Aa`;
}

function log(msg) {
  console.log(`[seed] ${msg}`);
}

async function ensureUser(auth, { name, email, role, phone, area, bio }) {
  const ctx = await auth.$context;
  const existing = await ctx.internalAdapter.findUserByEmail(email);
  if (existing) {
    return { user: existing, created: false, password: null };
  }
  const password = randomPassword();
  const result = await auth.api.signUpEmail({
    body: { name, email, password, role, phone, area, bio },
    asResponse: false,
  });
  const userId = result?.user?.id;
  if (!userId) throw new Error(`Failed to create seeded user: ${email}`);
  if (role && role !== "customer") {
    await ctx.internalAdapter.updateUser(userId, { role });
  }
  return { user: result.user, created: true, password };
}

async function upsertService(doc) {
  const res = await Service.updateOne(
    { technicianEmail: doc.technicianEmail, title: doc.title },
    { $setOnInsert: doc },
    { upsert: true }
  );
  return res.upsertedCount === 1 ? "created" : "skipped";
}

async function upsertBooking(doc) {
  // Deterministic natural key: one seeded booking per service+customer+status+marker.
  const filter = {
    serviceId: doc.serviceId,
    customerEmail: doc.customerEmail,
    status: doc.status,
    problemDescription: doc.problemDescription,
  };
  const res = await Booking.updateOne(filter, { $setOnInsert: doc }, { upsert: true });
  return res.upsertedCount === 1 ? "created" : "skipped";
}

async function main() {
  requireConfirm();
  const env = validateEnv();
  await connectDb(env.mongodbUri);
  const auth = await initAuth();

  const technicians = [
    {
      name: "Seed Technician One",
      email: `technician.one@${SEED_DOMAIN}`,
      role: "technician",
      phone: "+8801700000001",
      area: "Dhaka",
      bio: "Seeded technician for QA.",
    },
    {
      name: "Seed Technician Two",
      email: `technician.two@${SEED_DOMAIN}`,
      role: "technician",
      phone: "+8801700000002",
      area: "Chattogram",
      bio: "Seeded technician for QA.",
    },
  ];

  const customer = {
    name: "Seed Customer",
    email: `customer.one@${SEED_DOMAIN}`,
    role: "customer",
    phone: "+8801800000001",
    area: "Dhaka",
  };

  const createdCredentials = [];
  for (const t of technicians) {
    const r = await ensureUser(auth, t);
    log(`user ${t.email}: ${r.created ? "created" : "exists"}`);
    if (r.created) createdCredentials.push({ email: t.email, role: t.role, password: r.password });
  }
  const cust = await ensureUser(auth, customer);
  log(`user ${customer.email}: ${cust.created ? "created" : "exists"}`);
  if (cust.created) createdCredentials.push({ email: customer.email, role: customer.role, password: cust.password });

  const now = new Date();
  const svc = (overrides) => ({
    approvalStatus: "approved",
    isAvailable: true,
    createdAt: now,
    ...overrides,
  });

  const t1 = technicians[0];
  const t2 = technicians[1];
  const services = [
    svc({ title: "Seed Smartphone Screen Repair", category: "Smartphone", description: "Screen replacement and touch diagnostics for smartphones.", image: "https://placehold.co/600x400?text=Smartphone", basePrice: 40, estimatedDuration: "1-2 hours", serviceMode: "In Store", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
    svc({ title: "Seed Smartphone Battery Replacement", category: "Smartphone", description: "Battery health check and replacement for smartphones.", image: "https://placehold.co/600x400?text=Smartphone", basePrice: 30, estimatedDuration: "1 hour", serviceMode: "In Store", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
    svc({ title: "Seed Laptop Tune-Up", category: "Laptop & PC", description: "Laptop performance tune-up and basic diagnostics.", image: "https://placehold.co/600x400?text=Laptop+PC", basePrice: 35, estimatedDuration: "1-2 hours", serviceMode: "In Store", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
    svc({ title: "Seed Desktop Hardware Check", category: "Laptop & PC", description: "Desktop hardware inspection and troubleshooting.", image: "https://placehold.co/600x400?text=Laptop+PC", basePrice: 45, estimatedDuration: "2 hours", serviceMode: "Home Visit", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
    svc({ title: "Seed AC Servicing", category: "AC", description: "AC cleaning, gas check, and performance servicing.", image: "https://placehold.co/600x400?text=AC", basePrice: 50, estimatedDuration: "2 hours", serviceMode: "Home Visit", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
    svc({ title: "Seed AC Installation Check", category: "AC", description: "AC installation inspection and cooling test.", image: "https://placehold.co/600x400?text=AC", basePrice: 60, estimatedDuration: "2-3 hours", serviceMode: "Home Visit", serviceArea: "Chattogram", technicianName: t2.name, technicianEmail: t2.email }),
    svc({ title: "Seed Refrigerator Cooling Repair", category: "Refrigerator", description: "Diagnose and repair refrigerator cooling issues.", image: "https://placehold.co/600x400?text=Refrigerator", basePrice: 45, estimatedDuration: "1-2 hours", serviceMode: "Home Visit", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
    svc({ title: "Seed Refrigerator Maintenance", category: "Refrigerator", description: "Routine refrigerator maintenance and cleaning.", image: "https://placehold.co/600x400?text=Refrigerator", basePrice: 35, estimatedDuration: "1-2 hours", serviceMode: "Home Visit", serviceArea: "Chattogram", technicianName: t2.name, technicianEmail: t2.email }),
    svc({ title: "Seed TV Display Diagnosis", category: "TV", description: "TV display and power issue diagnosis.", image: "https://placehold.co/600x400?text=TV", basePrice: 40, estimatedDuration: "1-2 hours", serviceMode: "Home Visit", serviceArea: "Chattogram", technicianName: t2.name, technicianEmail: t2.email }),
    svc({ title: "Seed TV Sound Repair", category: "TV", description: "TV audio troubleshooting and minor repair.", image: "https://placehold.co/600x400?text=TV", basePrice: 35, estimatedDuration: "1-2 hours", serviceMode: "Home Visit", serviceArea: "Chattogram", technicianName: t2.name, technicianEmail: t2.email }),
    svc({ title: "Seed Washing Machine Drum Service", category: "Washing Machine", description: "Washing machine drum and drainage servicing.", image: "https://placehold.co/600x400?text=Washing+Machine", basePrice: 50, estimatedDuration: "2 hours", serviceMode: "Home Visit", serviceArea: "Chattogram", technicianName: t2.name, technicianEmail: t2.email }),
    svc({ title: "Seed Electrical Outlet Repair", category: "Electrical", description: "Repair faulty outlets and basic electrical issues.", image: "https://placehold.co/600x400?text=Electrical", basePrice: 25, estimatedDuration: "1 hour", serviceMode: "Home Visit", serviceArea: "Dhaka", technicianName: t1.name, technicianEmail: t1.email }),
  ];

  let servicesCreated = 0;
  for (const s of services) {
    const r = await upsertService(s);
    if (r === "created") servicesCreated++;
  }
  log(`services: ${servicesCreated} created, ${services.length - servicesCreated} skipped`);

  const seededServices = await Service.find({ technicianEmail: { $in: technicians.map((t) => t.email) }, title: { $regex: /^Seed / } }).sort({ title: 1 }).lean();
  const byTitle = new Map(seededServices.map((s) => [s.title, s]));

  const bookingDefs = [
    { title: "Seed Smartphone Screen Repair", status: "requested", paymentStatus: "unpaid" },
    { title: "Seed Laptop Tune-Up", status: "accepted", paymentStatus: "unpaid" },
    { title: "Seed AC Servicing", status: "in-progress", paymentStatus: "unpaid" },
    { title: "Seed Electrical Outlet Repair", status: "completed", paymentStatus: "unpaid", finalAmount: 25 },
    { title: "Seed Refrigerator Cooling Repair", status: "cancelled", paymentStatus: "unpaid" },
    { title: "Seed TV Display Diagnosis", status: "rejected", paymentStatus: "unpaid" },
  ];

  let bookingsCreated = 0;
  for (const def of bookingDefs) {
    const service = byTitle.get(def.title);
    if (!service) continue;
    const doc = {
      serviceId: service._id,
      serviceTitle: service.title,
      serviceImage: service.image,
      category: service.category,
      basePrice: service.basePrice,
      technicianName: service.technicianName,
      technicianEmail: service.technicianEmail,
      customerName: customer.name,
      customerEmail: customer.email,
      customerPhone: customer.phone,
      address: "Seed Address, Dhaka",
      preferredDate: new Date("2026-04-15T10:00:00.000Z"),
      problemDescription: `Seed booking (${def.status}) for QA.`,
      status: def.status,
      finalAmount: def.finalAmount,
      paymentStatus: def.paymentStatus,
    };
    const r = await upsertBooking(doc);
    if (r === "created") bookingsCreated++;
  }
  log(`bookings: ${bookingsCreated} created, ${bookingDefs.length - bookingsCreated} skipped`);

  if (createdCredentials.length > 0) {
    console.log("[seed] created credentials (shown once):");
    for (const c of createdCredentials) {
      console.log(`  - role=${c.role} email=${c.email} password=${c.password}`);
    }
  } else {
    console.log("[seed] no new users created; no passwords generated.");
  }

  await mongoose.disconnect();
  log("done");
}

main().catch(async (error) => {
  console.error("[seed] failed:", error.message);
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
});
