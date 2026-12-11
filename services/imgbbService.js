async function uploadImageToImgBB({ buffer, filename, mimeType }) {
  const apiKey = process.env.IMGBB_API_KEY;
  if (typeof apiKey !== "string" || apiKey.trim() === "") {
    const error = new Error("Image upload is not configured");
    error.statusCode = 500;
    throw error;
  }

  const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (!allowed.has(mimeType)) {
    const error = new Error("Only JPEG, PNG, and WEBP images are allowed");
    error.statusCode = 400;
    throw error;
  }

  const form = new FormData();
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const safeName = (typeof filename === "string" && filename.trim() ? filename.trim() : `upload.${ext}`).replace(/[^a-zA-Z0-9._-]/g, "_");
  const blob = new Blob([buffer], { type: mimeType });
  form.append("image", blob, safeName);

  const endpoint = `https://api.imgbb.com/1/upload?key=${encodeURIComponent(apiKey.trim())}`;

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      body: form,
    });
  } catch (_err) {
    const error = new Error("Image upload failed");
    error.statusCode = 502;
    throw error;
  }

  let payload;
  try {
    payload = await response.json();
  } catch (_err) {
    payload = null;
  }

  if (!response.ok || !payload || payload.success !== true || !payload.data) {
    const message =
      payload && payload.error && typeof payload.error.message === "string"
        ? "Image upload failed"
        : "Image upload failed";
    const error = new Error(message);
    error.statusCode = 502;
    throw error;
  }

  const data = payload.data;
  return {
    url: data.display_url || data.url || null,
    displayUrl: data.display_url || null,
    deleteUrl: data.delete_url || null,
    width: typeof data.width === "number" ? data.width : (data.width ? Number(data.width) : null),
    height: typeof data.height === "number" ? data.height : (data.height ? Number(data.height) : null),
    size: typeof data.size === "number" ? data.size : (data.size ? Number(data.size) : null),
    mime: data.image && data.image.mime ? data.image.mime : mimeType,
    filename: data.image && data.image.filename ? data.image.filename : safeName,
  };
}

module.exports = { uploadImageToImgBB };
