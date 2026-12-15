import test from "node:test";
import assert from "node:assert/strict";
import { api, uploadTextbook, extractFile, getCheckJob, getTextbookJob } from "../src/lib/api.js";

test("api, uploadTextbook, and extractFile dispatch soide:auth-required on 401 and forward AbortSignal", async () => {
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
  } finally {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
    globalThis.CustomEvent = origCustomEvent;
  }
});
