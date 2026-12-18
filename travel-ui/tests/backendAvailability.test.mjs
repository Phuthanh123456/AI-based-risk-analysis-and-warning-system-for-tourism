import test from "node:test";
import assert from "node:assert/strict";
import { createBackendGate } from "../src/backendAvailability.js";

const ready = () => ({ ok: true, json: async () => ({ ok: true }) });

test("concurrent requests share a health probe and one cancelled consumer cannot cancel others", async () => {
  let finish, calls = 0, providerSignal;
  const gate = createBackendGate({ fetcher: (_url, { signal }) => {
    calls++; providerSignal = signal;
    return new Promise(resolve => { finish = () => resolve(ready()); });
  } });
  const controller = new AbortController();
  const first = gate.wait(controller.signal), second = gate.wait();
  const cancelled = assert.rejects(first, { name: "AbortError" });
  controller.abort();
  await cancelled;
  assert.equal(providerSignal.aborted, false);
  finish();
  await second;
  await gate.wait();
  assert.equal(calls, 1);
});

test("a cancelled mount can be followed immediately by a new consumer", async () => {
  const states = [];
  const gate = createBackendGate({ onState: state => states.push(state), fetcher: (_url, { signal }) =>
    new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      queueMicrotask(() => resolve(ready()));
    }) });
  const controller = new AbortController();
  const first = gate.wait(controller.signal);
  const cancelled = assert.rejects(first, { name: "AbortError" });
  controller.abort();
  await gate.wait();
  await cancelled;
  assert.equal(states.at(-1), "ready");
});

test("startup retries only health and rejects Render HTML instead of treating it as readiness", async () => {
  let calls = 0;
  const urls = [];
  const gate = createBackendGate({ pauseMs: 1, budgetMs: 1000, fetcher: async url => {
    urls.push(url);
    calls++;
    if (calls === 1) return { ok: false, json: async () => ({}) };
    if (calls === 2) return { ok: true, json: async () => { throw new SyntaxError("HTML startup page"); } };
    return ready();
  } });
  await gate.wait();
  assert.deepEqual(urls, ["/health", "/health", "/health"]);
});

test("an unavailable backend reaches a finite deadline and can be retried explicitly", async () => {
  let available = false;
  const states = [];
  const gate = createBackendGate({ budgetMs: 40, attemptMs: 10, pauseMs: 1, onState: state => states.push(state),
    fetcher: (_url, { signal }) => available ? Promise.resolve(ready()) : new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Timeout", "AbortError")));
    }) });
  await assert.rejects(gate.wait(), /Máy chủ chưa sẵn sàng/);
  assert.equal(states.at(-1), "unavailable");
  available = true;
  await gate.retry();
  assert.equal(states.at(-1), "ready");
});
