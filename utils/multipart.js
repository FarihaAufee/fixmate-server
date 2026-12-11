const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

function getBoundary(contentType) {
  if (typeof contentType !== "string") return null;
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  const boundary = (match && (match[1] || match[2]) || "").trim();
  return boundary || null;
}

function parseHeaders(headerBlock) {
  const headers = {};
  for (const line of headerBlock.split("\r\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    headers[key] = value;
  }
  return headers;
}

function parseContentDisposition(value) {
  const result = { name: null, filename: null };
  if (typeof value !== "string") return result;
  for (const part of value.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    let val = trimmed.slice(eq + 1).trim();
    if (val.startsWith("\"") && val.endsWith("\"")) {
      val = val.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    if (key === "name") result.name = val;
    if (key === "filename") result.filename = val;
  }
  return result;
}

function parseMultipart(buffer, contentType) {
  const boundary = getBoundary(contentType);
  if (!boundary) {
    const error = new Error("Invalid multipart content type");
    error.statusCode = 400;
    throw error;
  }

  const delimiter = Buffer.from(`--${boundary}`);
  const endDelimiter = Buffer.from(`--${boundary}--`);
  const fields = {};
  const files = [];

  let pos = 0;
  // Find first boundary
  pos = buffer.indexOf(delimiter, pos);
  if (pos === -1) {
    const error = new Error("Invalid multipart payload");
    error.statusCode = 400;
    throw error;
  }
  pos += delimiter.length;

  while (pos < buffer.length) {
    // skip CRLF or check end
    if (buffer[pos] === 45 && buffer[pos + 1] === 45) {
      // preceding was end delimiter handled below
      break;
    }
    if (buffer[pos] === 13 && buffer[pos + 1] === 10) {
      pos += 2;
    } else if (buffer[pos] === 10) {
      pos += 1;
    }

    const nextBoundary = buffer.indexOf(delimiter, pos);
    if (nextBoundary === -1) break;

    // part is from pos to nextBoundary - 2 (CRLF before boundary)
    let partEnd = nextBoundary;
    if (partEnd >= 2 && buffer[partEnd - 2] === 13 && buffer[partEnd - 1] === 10) {
      partEnd -= 2;
    } else if (partEnd >= 1 && buffer[partEnd - 1] === 10) {
      partEnd -= 1;
    }

    const part = buffer.slice(pos, partEnd);
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    let headerBlock;
    let body;
    if (headerEnd !== -1) {
      headerBlock = part.slice(0, headerEnd).toString("utf8");
      body = part.slice(headerEnd + 4);
    } else {
      // try \n\n
      const headerEndLf = part.indexOf(Buffer.from("\n\n"));
      if (headerEndLf === -1) {
        pos = nextBoundary + delimiter.length;
        continue;
      }
      headerBlock = part.slice(0, headerEndLf).toString("utf8");
      body = part.slice(headerEndLf + 2);
    }

    const headers = parseHeaders(headerBlock);
    const disposition = parseContentDisposition(headers["content-disposition"]);
    if (disposition.name) {
      if (disposition.filename) {
        files.push({
          fieldname: disposition.name,
          filename: disposition.filename,
          mimeType: (headers["content-type"] || "application/octet-stream").split(";")[0].trim().toLowerCase(),
          buffer: body,
          size: body.length,
        });
      } else {
        fields[disposition.name] = body.toString("utf8");
      }
    }

    // move past boundary
    pos = nextBoundary + delimiter.length;
    // check for end
    if (buffer[pos] === 45 && buffer[pos + 1] === 45) {
      break;
    }
  }

  return { fields, files };
}

function validateImageFile(file) {
  const errors = [];
  if (!file) {
    errors.push("image file is required");
    return errors;
  }
  if (!file.filename || !file.size) {
    errors.push("image file is required");
    return errors;
  }
  if (!ALLOWED_MIME_TYPES.has(file.mimeType)) {
    errors.push("Only JPEG, PNG, and WEBP images are allowed");
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    errors.push("Image size must be 5 MB or less");
  }
  return errors;
}

module.exports = {
  parseMultipart,
  validateImageFile,
  MAX_FILE_SIZE_BYTES,
  ALLOWED_MIME_TYPES,
};
