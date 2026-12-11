const { parseMultipart, validateImageFile, MAX_FILE_SIZE_BYTES } = require("../utils/multipart");
const { uploadImageToImgBB } = require("../services/imgbbService");

function getPurpose(req) {
  const bodyPurpose = req.uploadFields && typeof req.uploadFields.purpose === "string"
    ? req.uploadFields.purpose.trim().toLowerCase()
    : "";
  const queryPurpose = typeof req.query.purpose === "string" ? req.query.purpose.trim().toLowerCase() : "";
  return bodyPurpose || queryPurpose || "profile";
}

function sendValidationError(res, errors) {
  return res.status(400).json({ ok: false, message: errors[0], errors });
}

async function uploadImage(req, res, next) {
  try {
    const contentType = req.headers["content-type"] || "";
    if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("multipart/form-data")) {
      return res.status(400).json({
        ok: false,
        message: "Content-Type must be multipart/form-data",
      });
    }

    if (!Buffer.isBuffer(req.body)) {
      return res.status(400).json({
        ok: false,
        message: "Invalid upload payload",
      });
    }

    let parsed;
    try {
      parsed = parseMultipart(req.body, contentType);
    } catch (error) {
      const status = error.statusCode || 400;
      return res.status(status).json({ ok: false, message: error.message || "Invalid multipart payload" });
    }

    const files = parsed.files || [];
    const imageFile = files.find((f) => f.fieldname === "image") || files[0];
    const extraFiles = files.filter((f) => f !== imageFile);
    if (extraFiles.length > 0) {
      // allow but not necessary; keep strict to single file
    }

    const errors = validateImageFile(imageFile);
    if (!files.length) {
      return sendValidationError(res, ["image file is required"]);
    }
    if (errors.length > 0) {
      return sendValidationError(res, errors);
    }

    const purpose = getPurpose({ uploadFields: parsed.fields, query: req.query });
    const allowedPurposes = new Set(["profile", "service"]);
    if (!allowedPurposes.has(purpose)) {
      return res.status(400).json({ ok: false, message: "purpose must be profile or service" });
    }

    const role = req.auth?.user?.role;
    const allowedRoles = new Set(["customer", "technician", "admin"]);
    if (!allowedRoles.has(role)) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }
    if (purpose === "service" && role !== "technician" && role !== "admin") {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    const result = await uploadImageToImgBB({
      buffer: imageFile.buffer,
      filename: imageFile.filename,
      mimeType: imageFile.mimeType,
    });

    return res.status(201).json({
      ok: true,
      data: {
        url: result.url,
        displayUrl: result.displayUrl,
        width: result.width,
        height: result.height,
        size: result.size,
        mime: result.mime,
        filename: result.filename,
        purpose,
      },
    });
  } catch (error) {
    // Never leak config details
    if (error && error.statusCode === 500 && error.message === "Image upload is not configured") {
      return res.status(500).json({ ok: false, message: "Image upload is not configured" });
    }
    if (error && error.statusCode === 502) {
      return res.status(502).json({ ok: false, message: "Image upload failed" });
    }
    if (error && error.statusCode === 400) {
      return res.status(400).json({ ok: false, message: error.message || "Invalid upload" });
    }
    return next(error);
  }
}

module.exports = { uploadImage, MAX_FILE_SIZE_BYTES };
