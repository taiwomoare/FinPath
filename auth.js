import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";

const ALLOWED_EMAIL = (process.env.ALLOWED_EMAIL || "user@example.com").toLowerCase();
const AUTH_COOKIE = "finance_session";
const STATE_COOKIE = "finance_oauth_state";
const NONCE_COOKIE = "finance_oauth_nonce";
const NEXT_COOKIE = "finance_oauth_next";
const AUTH_AGE_MS = 8 * 60 * 60 * 1000;
const FLOW_AGE_MS = 10 * 60 * 1000;

function cookies(header = "") {
  return Object.fromEntries(
    header.split(";").flatMap((pair) => {
      const index = pair.indexOf("=");
      if (index < 1) return [];
      return [[pair.slice(0, index).trim(), decodeURIComponent(pair.slice(index + 1).trim())]];
    }),
  );
}

function sameValue(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function sessionSignature(payload, secret) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function sessionValue(profile, secret) {
  const payload = Buffer.from(JSON.stringify({
    email: profile.email.toLowerCase(),
    subject: profile.sub,
    expiresAt: Date.now() + AUTH_AGE_MS,
  })).toString("base64url");
  return `${payload}.${sessionSignature(payload, secret)}`;
}

function readSession(value, secret) {
  if (!secret || typeof value !== "string") return null;
  const [payload, signature, extra] = value.split(".");
  if (!payload || !signature || extra || !sameValue(signature, sessionSignature(payload, secret))) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (session.email?.toLowerCase() !== ALLOWED_EMAIL || !session.subject || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function validatedBaseUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) {
    throw new Error("APP_BASE_URL must use HTTPS unless it is a localhost development URL.");
  }
  return url;
}

// Only paths on this app. Browsers read "/\host" like "//host", so backslashes and control
// characters are refused, and the target is rebuilt from a parse that must stay on our origin.
const REDIRECT_BASE = "http://finpath.invalid";
function safeRedirectTarget(value) {
  if (typeof value !== "string" || !value.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(value)) return "/";
  let url;
  try {
    url = new URL(value, REDIRECT_BASE);
  } catch {
    return "/";
  }
  if (url.origin !== REDIRECT_BASE) return "/";
  const target = `${url.pathname}${url.search}${url.hash}`;
  if (target.startsWith("//") || target.startsWith("/auth/") || target.startsWith("/login")) return "/";
  return target;
}

function icon(name, label = "") {
  const safeName = String(name).replace(/[^a-z0-9-]/gi, "");
  const safeLabel = String(label).replace(/"/g, "&quot;");
  return `<span class="ui-icon icon-${safeName}" ${safeLabel ? `role="img" aria-label="${safeLabel}"` : 'aria-hidden="true"'}></span>`;
}

export function createGoogleAuthentication({
  clientId = process.env.GOOGLE_CLIENT_ID,
  clientSecret = process.env.GOOGLE_CLIENT_SECRET,
  appBaseUrl = process.env.APP_BASE_URL,
  sessionSecret = process.env.SESSION_SECRET,
  oauthClient,
  localPass = process.env.LOCAL_PASS === "true" || process.env.LOCAL_PASS === "1",
} = {}) {
  const baseUrl = validatedBaseUrl(appBaseUrl);
  const configured = Boolean(clientId && clientSecret && baseUrl && sessionSecret && sessionSecret.length >= 32);
  const secureCookies = baseUrl?.protocol === "https:";
  const callbackUrl = baseUrl ? new URL("/auth/google/callback", baseUrl).toString() : "";
  const google = configured ? (oauthClient || new OAuth2Client(clientId, clientSecret, callbackUrl)) : null;
  const allowLocalPass = Boolean(localPass && baseUrl && baseUrl.hostname === "localhost");
  const flowCookieOptions = {
    httpOnly: true,
    secure: secureCookies,
    sameSite: "lax",
    path: "/auth",
    maxAge: FLOW_AGE_MS,
  };

  function localPassSessionValue() {
    return sessionValue({
      email: ALLOWED_EMAIL,
      sub: "localhost-pass-user",
    }, sessionSecret);
  }

  function currentSession(req) {
    return readSession(cookies(req.headers.cookie)[AUTH_COOKIE], sessionSecret);
  }

  // The Host header is client-controlled, so the local pass trusts only the TCP peer address.
  function allowLocalRequest(req) {
    if (!allowLocalPass) return false;
    const peer = String(req.socket?.remoteAddress || "").toLowerCase();
    return peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
  }

  function requireSignIn(req, res, next) {
    if (currentSession(req) || allowLocalRequest(req)) return next();
    const nextTarget = req.method === "GET" ? safeRedirectTarget(req.originalUrl) : "/";
    const sessionHint = req.method === "GET" ? "" : "&error=session";
    return res.redirect(`/login?next=${encodeURIComponent(nextTarget)}${sessionHint}`);
  }

  function loginPage(req, res) {
    const next = safeRedirectTarget(req.query.next);
    if (currentSession(req)) return res.redirect(next);
    const errors = {
      denied: "This Google account is not authorized for this dashboard.",
      oauth: "Google did not authorize this sign-in request. Confirm the app is in Testing mode and your account is a test user.",
      oauth_config: "Google rejected the app credentials or callback URL. Recheck the OAuth client secret and the authorized redirect URI.",
      state: "The sign-in session expired or its browser cookie was lost. Please start sign-in again in the same browser.",
      verify: "Google signed you in, but your identity response could not be verified. Please try again.",
      failed: "Google sign-in could not be completed. Please try again.",
      setup: "Google sign-in is not configured on this server yet. Add the OAuth settings described in the README, then restart.",
      session: "Your session expired before that change could be saved. Sign in again, then retry from the command center.",
    };
    return res.render("login", {
      configured: configured || allowLocalPass,
      next,
      error: errors[req.query.error] || "",
      icon,
      localPass: allowLocalPass,
    });
  }

  function beginLogin(req, res) {
    let refererPath = "";
    try {
      refererPath = req.headers.referer ? new URL(req.headers.referer).pathname : "";
    } catch {
      refererPath = "";
    }
    const next = safeRedirectTarget(req.query.next || refererPath);
    if (currentSession(req)) return res.redirect(next);
    if (allowLocalRequest(req)) {
      res.cookie(AUTH_COOKIE, localPassSessionValue(), {
        httpOnly: true,
        secure: false,
        sameSite: "lax",
        path: "/",
        maxAge: AUTH_AGE_MS,
      });
      return res.redirect(next || "/");
    }
    if (!configured) return res.redirect("/login?error=setup");
    const state = randomBytes(32).toString("hex");
    const nonce = randomBytes(32).toString("hex");
    res.cookie(STATE_COOKIE, state, flowCookieOptions);
    res.cookie(NONCE_COOKIE, nonce, flowCookieOptions);
    res.cookie(NEXT_COOKIE, next, flowCookieOptions);
    return res.redirect(google.generateAuthUrl({
      scope: ["openid", "email"],
      state,
      nonce,
      prompt: "select_account",
    }));
  }

  async function completeLogin(req, res) {
    const requestCookies = cookies(req.headers.cookie);
    const next = safeRedirectTarget(requestCookies[NEXT_COOKIE]);
    res.clearCookie(STATE_COOKIE, flowCookieOptions);
    res.clearCookie(NONCE_COOKIE, flowCookieOptions);
    res.clearCookie(NEXT_COOKIE, flowCookieOptions);
    if (currentSession(req) && typeof req.query.code !== "string") return res.redirect(next);
    if (typeof req.query.error === "string") {
      return res.redirect("/login?error=oauth");
    }
    if (!configured || !sameValue(req.query.state, requestCookies[STATE_COOKIE]) || typeof req.query.code !== "string") {
      return res.redirect("/login?error=state");
    }
    let tokens;
    try {
      ({ tokens } = await google.getToken(req.query.code));
    } catch (error) {
      const oauthError = error?.response?.data?.error;
      if (["invalid_client", "redirect_uri_mismatch", "invalid_grant", "unauthorized_client"].includes(oauthError)) {
        return res.redirect("/login?error=oauth_config");
      }
      return res.redirect("/login?error=failed");
    }
    if (!tokens.id_token) return res.redirect("/login?error=verify");
    try {
      const ticket = await google.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      const profile = ticket.getPayload();
      if (
        !profile ||
        !sameValue(profile.nonce, requestCookies[NONCE_COOKIE]) ||
        profile.email_verified !== true ||
        profile.email?.toLowerCase() !== ALLOWED_EMAIL
      ) {
        return res.redirect("/login?error=denied");
      }
      res.cookie(AUTH_COOKIE, sessionValue(profile, sessionSecret), {
        httpOnly: true,
        secure: secureCookies,
        sameSite: "lax",
        path: "/",
        maxAge: AUTH_AGE_MS,
      });
      return res.redirect(next);
    } catch {
      return res.redirect("/login?error=verify");
    }
  }

  function signOut(req, res) {
    res.clearCookie(AUTH_COOKIE, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "lax",
      path: "/",
    });
    return res.redirect("/login");
  }

  return {
    configured,
    loginPage,
    beginLogin,
    completeLogin,
    requireSignIn,
    signOut,
  };
}
