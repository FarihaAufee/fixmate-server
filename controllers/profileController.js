function pickProfile(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    image: user.image ?? null,
    role: user.role,
    phone: user.phone ?? null,
    area: user.area ?? null,
    bio: user.bio ?? null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function getMe(req, res) {
  return res.status(200).json({ ok: true, data: { user: pickProfile(req.auth.user) } });
}

const PROFILE_FIELDS = {
  name: { maxLength: 120, requireNonEmpty: true },
  phone: { maxLength: 40, nullable: true },
  area: { maxLength: 160, nullable: true },
  bio: { maxLength: 1000, nullable: true },
  image: { maxLength: 2048, nullable: true },
};

function validateProfileUpdate(body) {
  const errors = [];
  const update = {};

  for (const [field, rules] of Object.entries(PROFILE_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) {
      continue;
    }

    const value = body[field];

    if (value === null) {
      if (rules.nullable) {
        update[field] = null;
      } else {
        errors.push(`${field} must be a non-empty string`);
      }
      continue;
    }

    if (typeof value !== "string") {
      errors.push(`${field} must be a string`);
      continue;
    }

    const trimmed = value.trim();
    if (rules.requireNonEmpty && trimmed === "") {
      errors.push(`${field} must be a non-empty string`);
      continue;
    }

    if (trimmed.length > rules.maxLength) {
      errors.push(`${field} must be at most ${rules.maxLength} characters`);
      continue;
    }

    update[field] = trimmed;
  }

  return { update, errors };
}

async function updateMe(req, res, next) {
  try {
    const { getAuth } = require("../config/auth");
    const { fromNodeHeaders } = await import("better-auth/node");

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { update, errors } = validateProfileUpdate(body);

    if (errors.length > 0) {
      return res.status(400).json({
        ok: false,
        message: errors[0],
        errors,
      });
    }

    // Never allow role/email/id/password escalation through profile update.
    if (Object.keys(update).length === 0) {
      return res.status(400).json({ ok: false, message: "No valid profile fields provided" });
    }

    const result = await getAuth().api.updateUser({
      headers: fromNodeHeaders(req.headers),
      body: update,
    });

    if (!result?.status) {
      return res.status(400).json({ ok: false, message: "Profile update failed" });
    }

    const session = await getAuth().api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    const user = session?.user ?? { ...req.auth.user, ...update };

    return res.status(200).json({ ok: true, data: { user: pickProfile(user) } });
  } catch (error) {
    return next(error);
  }
}

module.exports = { getMe, updateMe, pickProfile };
