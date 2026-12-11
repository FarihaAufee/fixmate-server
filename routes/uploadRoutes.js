const express = require("express");
const { requireAuth } = require("../middleware/auth");
const { uploadImage } = require("../controllers/uploadController");

const router = express.Router();

function multipartRawParser(req, res, next) {
  const contentType = req.headers["content-type"] || "";
  if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("multipart/form-data")) {
    return next();
  }

  const chunks = [];
  let total = 0;
  const limit = 5 * 1024 * 1024;

  req.on("data", (chunk) => {
    total += chunk.length;
    if (total > limit) {
      res.status(400).json({ ok: false, message: "Image size must be 5 MB or less" });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (res.headersSent) return;
    req.body = Buffer.concat(chunks);
    next();
  });
  req.on("error", (err) => {
    if (res.headersSent) return;
    next(err);
  });
}

router.post("/image", requireAuth, multipartRawParser, uploadImage);

module.exports = router;
