const test = require("node:test");
const assert = require("node:assert/strict");

const { requireAuth } = require("../middleware/auth");
const { uploadImage } = require("../controllers/uploadController");
const { parseMultipart, validateImageFile } = require("../utils/multipart");
const { uploadImageToImgBB } = require("../services/imgbbService");

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeMultipart({ boundary, fieldName = "image", filename = "photo.jpg", contentType = "image/jpeg", content = Buffer.from("fake-image"), purpose }) {
  const parts = [];
  const push = (s) => parts.push(Buffer.from(s));
  if (purpose) {
    push(`--${boundary}\r\n`);
    push(`Content-Disposition: form-data; name="purpose"\r\n\r\n`);
    push(`${purpose}\r\n`);
  }
  push(`--${boundary}\r\n`);
  push(`Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n`);
  push(`Content-Type: ${contentType}\r\n\r\n`);
  parts.push(Buffer.from(content));
  push(`\r\n--${boundary}--\r\n`);
  return Buffer.concat(parts);
}

test("requireAuth rejects unauthenticated requests", async () => {
  const authModule = require("../config/auth");
  const original = authModule.getAuth;
  authModule.getAuth = () => ({ api: { getSession: async () => null } });
  const authPath = require.resolve("../middleware/auth");
  const configPath = require.resolve("../config/auth");
  // reload middleware so it picks up stubbed getAuth binding
  delete require.cache[authPath];
  const { requireAuth: requireAuthFresh } = require("../middleware/auth");
  try {
    const req = { headers: {} };
    const res = createRes();
    let nextCalled = false;
    await requireAuthFresh(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.message, "Authentication required");
  } finally {
    authModule.getAuth = original;
    delete require.cache[authPath];
  }
});

test("multipart parser extracts image file and fields", () => {
  const boundary = "boundary123";
  const buf = makeMultipart({ boundary, purpose: "profile" });
  const parsed = parseMultipart(buf, `multipart/form-data; boundary=${boundary}`);
  assert.equal(parsed.fields.purpose, "profile");
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0].fieldname, "image");
  assert.equal(parsed.files[0].filename, "photo.jpg");
  assert.equal(parsed.files[0].mimeType, "image/jpeg");
  assert.equal(parsed.files[0].size, Buffer.from("fake-image").length);
});

test("validateImageFile rejects missing/invalid/oversize", () => {
  const missing = validateImageFile(null);
  assert.ok(missing.some((e) => e.toLowerCase().includes("required")));
  const bad = validateImageFile({ filename: "x.gif", mimeType: "image/gif", size: 6 * 1024 * 1024, buffer: Buffer.alloc(1) });
  assert.ok(bad.includes("Only JPEG, PNG, and WEBP images are allowed"));
  assert.ok(bad.includes("Image size must be 5 MB or less"));
});

test("uploadImage rejects invalid content type and invalid file type", async () => {
  const req = { headers: { "content-type": "application/json" }, body: {}, auth: { user: { role: "customer" } }, query: {} };
  const res = createRes();
  await uploadImage(req, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /multipart\/form-data/);

  const boundary = "b1";
  const body = makeMultipart({ boundary, filename: "x.gif", contentType: "image/gif" });
  const req2 = { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body, auth: { user: { role: "customer" } }, query: {} };
  const res2 = createRes();
  await uploadImage(req2, res2, () => {});
  assert.equal(res2.statusCode, 400);
  assert.ok(res2.body.errors.includes("Only JPEG, PNG, and WEBP images are allowed"));
});

test("uploadImage rejects oversize file", async () => {
  const boundary = "b2";
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
  const body = makeMultipart({ boundary, filename: "big.png", contentType: "image/png", content: big });
  const req = { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body, auth: { user: { role: "customer" } }, query: {} };
  const res = createRes();
  await uploadImage(req, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.errors.includes("Image size must be 5 MB or less"));
});

test("uploadImage enforces service-role restriction and allows valid roles", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.IMGBB_API_KEY;
  process.env.IMGBB_API_KEY = "test-key";
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ success: true, data: { display_url: "https://i.ibb.co/test/display.jpg", width: "100", height: "80", size: 1234, image: { filename: "photo.jpg", mime: "image/jpeg" } } }),
  });
  try {
    const boundary = "b3";
    const body = makeMultipart({ boundary, filename: "ok.png", contentType: "image/png", purpose: "service" });
    const req = { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body, auth: { user: { role: "customer" } }, query: {} };
    const res = createRes();
    await uploadImage(req, res, () => {});
    assert.equal(res.statusCode, 403);

    const reqTech = { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body: makeMultipart({ boundary, filename: "ok.jpg", contentType: "image/jpeg", purpose: "service" }), auth: { user: { role: "technician" } }, query: {} };
    const resTech = createRes();
    await uploadImage(reqTech, resTech, (e) => { throw e; });
    assert.equal(resTech.statusCode, 201);
    assert.equal(resTech.body.data.purpose, "service");
    assert.equal(resTech.body.data.url, "https://i.ibb.co/test/display.jpg");

    const reqCust = { headers: { "content-type": "multipart/form-data; boundary=b5" }, body: makeMultipart({ boundary: "b5", filename: "ok.jpg", contentType: "image/jpeg", purpose: "profile" }), auth: { user: { role: "customer" } }, query: {} };
    const resCust = createRes();
    await uploadImage(reqCust, resCust, (e) => { throw e; });
    assert.equal(resCust.statusCode, 201);
    assert.equal(resCust.body.data.purpose, "profile");
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.IMGBB_API_KEY; else process.env.IMGBB_API_KEY = originalKey;
  }
});

test("uploadImage handles missing API key and ImgBB failures safely", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.IMGBB_API_KEY;
  delete process.env.IMGBB_API_KEY;
  try {
    const boundary = "b6";
    const body = makeMultipart({ boundary, filename: "photo.jpg", contentType: "image/jpeg", purpose: "profile" });
    const req = { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body, auth: { user: { role: "admin" } }, query: {} };
    const res = createRes();
    await uploadImage(req, res, (e) => { throw e; });
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.message, "Image upload is not configured");
  } finally {
    if (originalKey === undefined) delete process.env.IMGBB_API_KEY; else process.env.IMGBB_API_KEY = originalKey;
  }

  process.env.IMGBB_API_KEY = "super-secret-key";
  global.fetch = async () => ({ ok: false, json: async () => ({ success: false, error: { message: "bad super-secret-key" } }) });
  try {
    const boundary = "b7";
    const req = { headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body: makeMultipart({ boundary, filename: "photo.jpg", contentType: "image/jpeg", purpose: "profile" }), auth: { user: { role: "customer" } }, query: {} };
    const res = createRes();
    await uploadImage(req, res, (e) => { throw e; });
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.message, "Image upload failed");
    assert.ok(!JSON.stringify(res.body).includes("super-secret-key"));

    global.fetch = async () => { throw new Error("network down"); };
    const req2 = { headers: { "content-type": "multipart/form-data; boundary=b8" }, body: makeMultipart({ boundary: "b8", filename: "photo.jpg", contentType: "image/jpeg", purpose: "profile" }), auth: { user: { role: "customer" } }, query: {} };
    const res2 = createRes();
    await uploadImage(req2, res2, (e) => { throw e; });
    assert.equal(res2.statusCode, 502);
    assert.equal(res2.body.message, "Image upload failed");
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.IMGBB_API_KEY; else process.env.IMGBB_API_KEY = originalKey;
  }
});

test("uploadImageToImgBB does not leak key in thrown error", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.IMGBB_API_KEY;
  process.env.IMGBB_API_KEY = "super-secret-key";
  global.fetch = async (url) => {
    assert.ok(String(url).includes("key="));
    return { ok: false, json: async () => ({ success: false, error: { message: "bad super-secret-key" } }) };
  };
  try {
    await assert.rejects(
      () => uploadImageToImgBB({ buffer: Buffer.from("x"), filename: "a.jpg", mimeType: "image/jpeg" }),
      (err) => {
        assert.equal(err.statusCode, 502);
        assert.equal(err.message, "Image upload failed");
        assert.ok(!String(err.message).includes("super-secret-key"));
        return true;
      }
    );
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.IMGBB_API_KEY; else process.env.IMGBB_API_KEY = originalKey;
  }
});
