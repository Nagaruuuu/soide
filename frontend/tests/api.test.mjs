import test from "node:test";
import assert from "node:assert/strict";
import * as apiModule from "../src/lib/api.js";
const { api, authLogin, runCheckAsync, uploadTextbook, extractFile, getCheckJob, getTextbookJob } = apiModule;

test("api, uploadTextbook, and extractFile dispatch soide:auth-required ONLY on 401 AUTH_REQUIRED outside /api/auth/ and forward AbortSignal", async () => {
  const events = [];
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const origCustomEvent = globalThis.CustomEvent;

  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.window = {
    dispatchEvent(evt) {
      events.push(evt);
    },
  };

  try {
    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message_vi: "Cần đăng nhập", error_code: "AUTH_REQUIRED" }),
    });

    await assert.rejects(() => api("/api/checks"), (e) => e.status === 401);
    await assert.rejects(() => uploadTextbook({ file: new Blob(["x"]), subject: "Tin học" }), (e) => e.status === 401);
    await assert.rejects(() => extractFile(new Blob(["x"])), (e) => e.status === 401);
    assert.equal(events.length, 3);
    assert.ok(events.every((e) => e.type === "soide:auth-required"));

    // 401 on /api/auth/* must NOT dispatch even if error_code is AUTH_REQUIRED
    events.length = 0;
    await assert.rejects(() => api("/api/auth/login", { method: "POST" }), (e) => e.status === 401);
    assert.equal(events.length, 0);

    // 401 INVALID_LOGIN must NOT dispatch soide:auth-required
    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message_vi: "Sai email hoặc mật khẩu.", error_code: "INVALID_LOGIN" }),
    });
    await assert.rejects(() => authLogin({ email: "a@b.c", password: "wrong" }), (e) => e.status === 401 && e.code === "INVALID_LOGIN");
    await assert.rejects(() => api("/api/checks"), (e) => e.status === 401);
    await assert.rejects(() => uploadTextbook({ file: new Blob(["x"]), subject: "Tin học" }), (e) => e.status === 401);
    await assert.rejects(() => extractFile(new Blob(["x"])), (e) => e.status === 401);
    assert.equal(events.length, 0);

    // Forward AbortSignal on getCheckJob, getTextbookJob, runCheckAsync, uploadTextbook, extractFile
    let seenSignal = null;
    globalThis.fetch = async (_url, opts) => {
      seenSignal = opts?.signal;
      return { ok: true, status: 200, json: async () => ({ status: "done" }) };
    };
    const ac = new AbortController();
    await getCheckJob("job-1", { signal: ac.signal });
    assert.equal(seenSignal, ac.signal);
    seenSignal = null;
    await getTextbookJob("job-2", { signal: ac.signal });
    assert.equal(seenSignal, ac.signal);
    seenSignal = null;
    await runCheckAsync("chk-1", {}, { signal: ac.signal });
    assert.equal(seenSignal, ac.signal);
    seenSignal = null;
    await uploadTextbook({ file: new Blob(["x"]), subject: "Tin học" }, { signal: ac.signal });
    assert.equal(seenSignal, ac.signal);
    seenSignal = null;
    await extractFile(new Blob(["x"]), { signal: ac.signal });
    assert.equal(seenSignal, ac.signal);
  } finally {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
    globalThis.CustomEvent = origCustomEvent;
  }
});

test("unused guessGroup helper is removed from api.js", () => {
  assert.equal("guessGroup" in apiModule, false);
});
