import { randomBytes, timingSafeEqual } from "node:crypto";

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
].join("; ");
const secureCookies = process.env.NODE_ENV === "production" || /^https:\/\//i.test(process.env.APP_BASE_URL || "");

function cookies(header = "") {
  return Object.fromEntries(
    header.split(";").flatMap((pair) => {
      const index = pair.indexOf("=");
      if (index < 1) return [];
      return [[pair.slice(0, index).trim(), decodeURIComponent(pair.slice(index + 1).trim())]];
    }),
  );
}

export function securityHeaders(req, res, next) {
  const headers = {
    "Content-Security-Policy": CSP,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Origin-Agent-Cluster": "?1",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
  if (secureCookies) headers["Strict-Transport-Security"] = "max-age=31536000";
  res.set(headers);
  next();
}

export function issueCsrf(req, res) {
  const existing = cookies(req.headers.cookie).finance_csrf;
  const token = existing && /^[a-f0-9]{64}$/.test(existing) ? existing : randomBytes(32).toString("hex");
  if (token !== existing) {
    res.cookie("finance_csrf", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: secureCookies,
      path: "/",
      maxAge: 2 * 60 * 60 * 1000,
    });
  }
  return token;
}

export function requireCsrf(req, res, next) {
  const provided = typeof req.body?._csrf === "string" ? req.body._csrf : "";
  const expected = cookies(req.headers.cookie).finance_csrf || "";
  if (
    !/^[a-f0-9]{64}$/.test(provided) ||
    !/^[a-f0-9]{64}$/.test(expected) ||
    !timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
  ) {
    const error = new Error("Request verification failed.");
    error.status = 403;
    error.title = "That request expired";
    error.detail = "The page token no longer matched your browser session. Return to the dashboard, refresh, and try the change again.";
    return next(error);
  }
  return next();
}
