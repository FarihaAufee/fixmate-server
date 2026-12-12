const { getAuth } = require("../config/auth");

let fromNodeHeadersPromise;

function loadFromNodeHeaders() {
  if (!fromNodeHeadersPromise) {
    fromNodeHeadersPromise = import("better-auth/node").then(
      (module) => module.fromNodeHeaders
    );
  }
  return fromNodeHeadersPromise;
}

async function requireAuth(req, res, next) {
  try {
    const fromNodeHeaders = await loadFromNodeHeaders();
    const session = await getAuth().api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    req.auth = session;
    return next();
  } catch (error) {
    return next(error);
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.auth?.user) {
      return res.status(401).json({ ok: false, message: "Authentication required" });
    }

    if (!allowedRoles.includes(req.auth.user.role)) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }

    return next();
  };
}

module.exports = { requireAuth, requireRole };
