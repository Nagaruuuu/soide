import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseCookies, verifyToken, setAuthCookie, clearAuthCookie, requireAuth } from "../src/modules/auth/auth.js";
import { validateEnv, authSecret } from "../src/config.js";

function signRaw(payloadObj, secret) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const body = `${header}.${payload}`;
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

test("parseCookies: malformed %-encoding does not throw URIError", () => {
  const res = parseCookies("bad=%E0%A4%A; ok=hello%20world");
  assert.equal(res.ok, "hello world");
  assert.equal(res.bad, "%E0%A4%A");
});

test("verifyToken: rejects validly signed JWT missing exp or non-numeric exp", () => {
  const noExp = signRaw({ sub: "admin-1", role: "admin" }, authSecret());
  assert.equal(verifyToken(noExp), null);

  const strExp = signRaw({ sub: "admin-1", exp: "9999999999" }, authSecret());
  assert.equal(verifyToken(strExp), null);

  const valid = signRaw({ sub: "admin-1", exp: Math.floor(Date.now() / 1000) + 3600 }, authSecret());
  assert.equal(verifyToken(valid)?.sub, "admin-1");
});

test("setAuthCookie & clearAuthCookie: Secure flag respects HTTP vs HTTPS in production", () => {
  const origEnv = process.env.NODE_ENV;
  const origSec = process.env.COOKIE_SECURE;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.COOKIE_SECURE;

    const headersHttp = {};
    const resHttp = { setHeader: (k, v) => { headersHttp[k] = v; } };
    const reqHttp = { secure: false, headers: {} };
    setAuthCookie(resHttp, "tok1", reqHttp);
    assert.ok(!/; Secure/i.test(headersHttp["Set-Cookie"]), `Unexpected Secure on HTTP: ${headersHttp["Set-Cookie"]}`);

    const headersHttps = {};
    const resHttps = { setHeader: (k, v) => { headersHttps[k] = v; } };
    const reqHttps = { secure: false, headers: { "x-forwarded-proto": "https" } };
    setAuthCookie(resHttps, "tok2", reqHttps);
    assert.ok(/; Secure/i.test(headersHttps["Set-Cookie"]), `Missing Secure on HTTPS: ${headersHttps["Set-Cookie"]}`);

    clearAuthCookie(resHttps, reqHttps);
    assert.ok(/; Secure/i.test(headersHttps["Set-Cookie"]), `clearAuthCookie missing Secure: ${headersHttps["Set-Cookie"]}`);
  } finally {
    process.env.NODE_ENV = origEnv;
    if (origSec === undefined) delete process.env.COOKIE_SECURE; else process.env.COOKIE_SECURE = origSec;
  }
});

test("requireAuth: allows valid x-admin-key even when AUTH_REQUIRED=1", () => {
  const origAuth = process.env.AUTH_REQUIRED;
  const origKey = process.env.ADMIN_API_KEY;
  try {
    process.env.AUTH_REQUIRED = "1";
    process.env.ADMIN_API_KEY = "super-secret-admin-key-123";
    let calledNext = false;
    let statusCode = null;
    const req = { headers: { "x-admin-key": "super-secret-admin-key-123" }, user: { authenticated: false } };
    const res = { status: (c) => { statusCode = c; return { json: () => {} }; } };
    requireAuth(req, res, () => { calledNext = true; });
    assert.equal(calledNext, true);
    assert.equal(statusCode, null);
  } finally {
    if (origAuth === undefined) delete process.env.AUTH_REQUIRED; else process.env.AUTH_REQUIRED = origAuth;
    if (origKey === undefined) delete process.env.ADMIN_API_KEY; else process.env.ADMIN_API_KEY = origKey;
  }
});

test("validateEnv: rejects missing or weak AUTH_SECRET when AUTH_REQUIRED=1", () => {
  const origAuth = process.env.AUTH_REQUIRED;
  const origSecret = process.env.AUTH_SECRET;
  try {
    process.env.AUTH_REQUIRED = "1";
    delete process.env.AUTH_SECRET;
    const p1 = validateEnv();
    assert.ok(p1.some((m) => /AUTH_SECRET/.test(m)), `Expected AUTH_SECRET error, got: ${JSON.stringify(p1)}`);

    process.env.AUTH_SECRET = "short";
    const p2 = validateEnv();
    assert.ok(p2.some((m) => /AUTH_SECRET/.test(m)), `Expected weak AUTH_SECRET error, got: ${JSON.stringify(p2)}`);

    process.env.AUTH_SECRET = "a-very-strong-secret-at-least-16-chars";
    const p3 = validateEnv();
    assert.ok(!p3.some((m) => /AUTH_SECRET/.test(m)));
  } finally {
    if (origAuth === undefined) delete process.env.AUTH_REQUIRED; else process.env.AUTH_REQUIRED = origAuth;
    if (origSecret === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = origSecret;
  }
});
