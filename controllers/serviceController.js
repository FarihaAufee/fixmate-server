const mongoose = require("mongoose");
const Service = require("../models/Service");

const EDITABLE_FIELDS = [
  "title",
  "category",
  "description",
  "image",
  "basePrice",
  "estimatedDuration",
  "serviceMode",
  "serviceArea",
];

const FIELD_LIMITS = {
  title: 160,
  category: 80,
  description: 5000,
  image: 2048,
  estimatedDuration: 80,
  serviceMode: 80,
  serviceArea: 160,
};

const APPROVAL_STATUSES = ["pending", "approved", "rejected"];
const PUBLIC_SORT_ALIASES = {
  newest: "newest",
  "price-asc": "price-asc",
  price_asc: "price-asc",
  "price-desc": "price-desc",
  price_desc: "price-desc",
};
const PUBLIC_SORTS = {
  newest: { createdAt: -1, _id: -1 },
  "price-asc": { basePrice: 1, _id: 1 },
  "price-desc": { basePrice: -1, _id: -1 },
};

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getBody(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return {};
  }
  return req.body;
}

function getSessionEmail(req) {
  const email = req.auth?.user?.email;
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function toService(doc, includeEmail = false) {
  const value = typeof doc.toObject === "function" ? doc.toObject() : doc;
  const service = {
    id: value._id.toString(),
    title: value.title,
    category: value.category,
    description: value.description,
    image: value.image,
    basePrice: value.basePrice,
    estimatedDuration: value.estimatedDuration,
    serviceMode: value.serviceMode,
    serviceArea: value.serviceArea,
    technicianName: value.technicianName,
    approvalStatus: value.approvalStatus,
    isAvailable: value.isAvailable,
    createdAt: value.createdAt,
  };

  if (includeEmail) {
    service.technicianEmail = value.technicianEmail;
  }

  return service;
}

function sendValidationError(res, errors) {
  return res.status(400).json({
    ok: false,
    message: errors[0],
    errors,
  });
}

function validateServiceInput(body, { partial, allowAvailability = false }) {
  const values = {};
  const errors = [];

  for (const field of EDITABLE_FIELDS) {
    const hasField = Object.prototype.hasOwnProperty.call(body, field);

    if (!hasField) {
      if (!partial) {
        errors.push(`${field} is required`);
      }
      continue;
    }

    if (field === "basePrice") {
      if (
        typeof body[field] !== "number" ||
        !Number.isFinite(body[field]) ||
        body[field] < 0
      ) {
        errors.push("basePrice must be a non-negative number");
        continue;
      }
      values[field] = body[field];
      continue;
    }

    if (typeof body[field] !== "string" || body[field].trim() === "") {
      errors.push(`${field} must be a non-empty string`);
      continue;
    }

    const value = body[field].trim();
    if (value.length > FIELD_LIMITS[field]) {
      errors.push(`${field} must be at most ${FIELD_LIMITS[field]} characters`);
      continue;
    }

    values[field] = value;
  }

  if (allowAvailability && Object.prototype.hasOwnProperty.call(body, "isAvailable")) {
    if (typeof body.isAvailable !== "boolean") {
      errors.push("isAvailable must be a boolean");
    } else {
      values.isAvailable = body.isAvailable;
    }
  }

  if (Object.keys(values).length === 0) {
    errors.push("At least one valid service field is required");
  }

  return { values, errors };
}

function parseQueryString(value, name, errors, maxLength) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string") {
    errors.push(`${name} must be a single string`);
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.length > maxLength) {
    errors.push(`${name} must be at most ${maxLength} characters`);
    return null;
  }

  return trimmed;
}

function parseQueryNumber(value, name, errors) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${name} must be a number`);
    return null;
  }

  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    errors.push(`${name} must be a non-negative number`);
    return null;
  }

  return number;
}

function parseQueryInteger(value, name, errors) {
  if (value === undefined) {
    return null;
  }

  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    errors.push(`${name} must be a positive integer`);
    return null;
  }

  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    errors.push(`${name} must be a positive integer`);
    return null;
  }

  return number;
}

function parsePublicListQuery(query) {
  const errors = [];
  const search = parseQueryString(query.q, "q", errors, 200);
  const category = parseQueryString(query.category, "category", errors, 80);
  const location = parseQueryString(query.location, "location", errors, 160);
  const minPrice = parseQueryNumber(query.minPrice, "minPrice", errors);
  const maxPrice = parseQueryNumber(query.maxPrice, "maxPrice", errors);
  const page = parseQueryInteger(query.page, "page", errors) ?? 1;
  let limit = parseQueryInteger(query.limit, "limit", errors) ?? 20;
  limit = Math.min(limit, 100);

  let sort = "newest";
  if (query.sort !== undefined) {
    if (
      typeof query.sort !== "string" ||
      !Object.prototype.hasOwnProperty.call(PUBLIC_SORT_ALIASES, query.sort)
    ) {
      errors.push("sort must be one of price-asc, price-desc, newest");
    } else {
      sort = PUBLIC_SORT_ALIASES[query.sort];
    }
  }

  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    errors.push("minPrice cannot be greater than maxPrice");
  }

  return {
    errors,
    params: { search, category, location, minPrice, maxPrice, page, limit, sort },
  };
}

function parseApprovalStatus(value, errors) {
  if (value === undefined) {
    return null;
  }

  const status = parseQueryString(value, "status", errors, 20);
  if (status === null) {
    return null;
  }

  if (!APPROVAL_STATUSES.includes(status)) {
    errors.push("status must be one of pending, approved, rejected");
    return null;
  }

  return status;
}

function buildPublicFilter({ search, category, location, minPrice, maxPrice }) {
  const filter = {
    approvalStatus: "approved",
    isAvailable: true,
  };

  if (search) {
    const regex = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [
      { title: regex },
      { description: regex },
      { category: regex },
      { serviceArea: regex },
    ];
  }

  if (category) {
    filter.category = {
      $regex: `^${escapeRegex(category)}$`,
      $options: "i",
    };
  }

  if (location) {
    filter.serviceArea = {
      $regex: escapeRegex(location),
      $options: "i",
    };
  }

  if (minPrice !== null || maxPrice !== null) {
    filter.basePrice = {};
    if (minPrice !== null) {
      filter.basePrice.$gte = minPrice;
    }
    if (maxPrice !== null) {
      filter.basePrice.$lte = maxPrice;
    }
  }

  return filter;
}

async function createService(req, res, next) {
  try {
    const user = req.auth?.user;
    const technicianEmail = getSessionEmail(req);

    if (!user || !technicianEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const { values, errors } = validateServiceInput(getBody(req), { partial: false });
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const technicianName = String(user.name || technicianEmail).trim();

    const service = await Service.create({
      ...values,
      technicianName,
      technicianEmail,
      approvalStatus: "pending",
      isAvailable: true,
    });

    return res.status(201).json({
      ok: true,
      data: toService(service, true),
    });
  } catch (error) {
    return next(error);
  }
}

async function listMyServices(req, res, next) {
  try {
    const technicianEmail = getSessionEmail(req);
    if (!technicianEmail) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    const services = await Service.find({ technicianEmail })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    return res.json({
      ok: true,
      data: services.map((service) => toService(service, true)),
      meta: { total: services.length },
    });
  } catch (error) {
    return next(error);
  }
}

async function updateOwnService(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid service id" });
    }

    const { values, errors } = validateServiceInput(getBody(req), {
      partial: true,
      allowAvailability: true,
    });
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const service = await Service.findById(req.params.id);
    if (!service) {
      return res.status(404).json({ ok: false, message: "Service not found" });
    }

    const technicianEmail = getSessionEmail(req);
    if (!technicianEmail || service.technicianEmail !== technicianEmail) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    Object.assign(service, values, { approvalStatus: "pending" });
    await service.save();

    return res.json({
      ok: true,
      data: toService(service, true),
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteOwnService(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid service id" });
    }

    const service = await Service.findById(req.params.id);
    if (!service) {
      return res.status(404).json({ ok: false, message: "Service not found" });
    }

    const technicianEmail = getSessionEmail(req);
    if (!technicianEmail || service.technicianEmail !== technicianEmail) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    await service.deleteOne();
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
}

async function listAllServices(req, res, next) {
  try {
    const errors = [];
    const status = parseApprovalStatus(req.query.status, errors);
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const filter = status ? { approvalStatus: status } : {};
    const services = await Service.find(filter).sort({ createdAt: -1, _id: -1 }).lean();

    return res.json({
      ok: true,
      data: services.map((service) => toService(service, true)),
      meta: { total: services.length },
    });
  } catch (error) {
    return next(error);
  }
}

async function setApprovalStatus(req, res, next, approvalStatus) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid service id" });
    }

    const service = await Service.findByIdAndUpdate(
      req.params.id,
      { $set: { approvalStatus } },
      { new: true, runValidators: true }
    ).lean();

    if (!service) {
      return res.status(404).json({ ok: false, message: "Service not found" });
    }

    return res.json({
      ok: true,
      data: toService(service, true),
    });
  } catch (error) {
    return next(error);
  }
}

function approveService(req, res, next) {
  return setApprovalStatus(req, res, next, "approved");
}

function rejectService(req, res, next) {
  return setApprovalStatus(req, res, next, "rejected");
}

async function listPublicServices(req, res, next) {
  try {
    const { errors, params } = parsePublicListQuery(req.query);
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const filter = buildPublicFilter(params);
    const sort = PUBLIC_SORTS[params.sort];
    const skip = (params.page - 1) * params.limit;

    const [total, services] = await Promise.all([
      Service.countDocuments(filter),
      Service.find(filter).sort(sort).skip(skip).limit(params.limit).lean(),
    ]);

    return res.json({
      ok: true,
      data: services.map((service) => toService(service)),
      meta: {
        page: params.page,
        limit: params.limit,
        total,
        hasMore: skip + services.length < total,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function getPublicServiceById(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid service id" });
    }

    const service = await Service.findOne({
      _id: req.params.id,
      approvalStatus: "approved",
      isAvailable: true,
    }).lean();

    if (!service) {
      return res.status(404).json({ ok: false, message: "Service not found" });
    }

    return res.json({
      ok: true,
      data: toService(service),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createService,
  listMyServices,
  updateOwnService,
  deleteOwnService,
  listAllServices,
  approveService,
  rejectService,
  listPublicServices,
  getPublicServiceById,
};
