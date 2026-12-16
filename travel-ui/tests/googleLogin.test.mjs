import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleLoader } from "../src/screens/googleIdentity.js";
import { apiGoogleLogin } from "../src/api.js";
import { backendGate } from "../src/backendAvailability.js";

function readyBackend(t) { t.mock.method(backendGate, "wait", async () => {}); }

function browser() {
  const scripts = [];
  const window = { setTimeout, clearTimeout };
  const document = {
    createElement: () => ({ remove() { this.removed = true; } }),
    head: { appendChild: script => scripts.push(script) },
  };
  return { window, document, scripts };
}

test("concurrent Google SDK consumers share one download", async () => {
  const { window, document, scripts } = browser();
  const load = createGoogleLoader(window, document);
  const first = load(), second = load();
  assert.equal(first, second);
  assert.equal(scripts.length, 1);
  window.google = { accounts: { id: {} } };
  scripts[0].onload();
  await Promise.all([first, second]);
  await load();
  assert.equal(scripts.length, 1);
});

test("a stalled SDK download expires and can be retried", async () => {
  const { window, document, scripts } = browser();
  const load = createGoogleLoader(window, document, 15);
  await assert.rejects(load(), /unavailable/);
  assert.equal(scripts[0].removed, true);
  const retried = load();
  assert.equal(scripts.length, 2);
  window.google = { accounts: { id: {} } };
  scripts[1].onload();
  await retried;
});

test("a downloaded script without Google Identity is an error, not success", async () => {
  const { window, document, scripts } = browser();
  const pending = createGoogleLoader(window, document)();
  scripts[0].onload();
  await assert.rejects(pending, /unavailable/);
});

test("Google login bounds verification after readiness, posts once and respects cancellation", async t => {
  readyBackend(t);
  const deadlines = [];
  const originalTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, milliseconds) => {
    deadlines.push(milliseconds);
    return originalTimer(callback, milliseconds);
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls++;
    assert.equal(url, "/api/auth/google");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), { credential: "test-credential" });
    return { ok: true, json: async () => ({ token: "jwt", user: { email: "test@example.com" } }) };
  });
  assert.equal((await apiGoogleLogin("test-credential")).token, "jwt");
  assert.deepEqual(deadlines, [20000]);
  assert.equal(calls, 1);

  t.mock.method(globalThis, "fetch", (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
  }));
  const controller = new AbortController();
  const pending = apiGoogleLogin("cancelled", controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("a stalled Google login ends with an actionable error and no retry", async t => {
  readyBackend(t);
  const originalTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", callback => originalTimer(callback, 15));
  let calls = 0;
  t.mock.method(globalThis, "fetch", (_url, { signal }) => {
    calls++;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Timeout", "AbortError")));
    });
  });
  await assert.rejects(apiGoogleLogin("test"), /Đăng nhập Google.*thử lại/);
  assert.equal(calls, 1);
});

test("backend verification errors are surfaced to the login screen", async t => {
  readyBackend(t);
  t.mock.method(globalThis, "fetch", async () => ({
    ok: false, status: 503, json: async () => ({ detail: "Google verification temporarily unavailable" }),
  }));
  await assert.rejects(apiGoogleLogin("test"), /verification temporarily unavailable/);
});

test("Google credentials are sent only after the backend is ready", async t => {
  let wake, calls = 0;
  t.mock.method(backendGate, "wait", () => new Promise(resolve => { wake = resolve; }));
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return { ok: true, json: async () => ({ token: "jwt", user: { email: "test@example.com" } }) };
  });
  const pending = apiGoogleLogin("test");
  assert.equal(calls, 0);
  wake();
  await pending;
  assert.equal(calls, 1);
});
