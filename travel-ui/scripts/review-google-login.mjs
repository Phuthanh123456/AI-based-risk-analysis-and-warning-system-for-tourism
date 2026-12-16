// Run Vite with VITE_GOOGLE_CLIENT_ID=local-test, then run this script.
// Google and backend responses are fixtures in a separate Chrome profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const base = process.env.UI_REVIEW_BASE || "http://127.0.0.1:5190";
const port = 9500 + Math.floor(Math.random() * 1000);
const profile = await mkdtemp(path.join(os.tmpdir(), "vtra-google-review-"));
const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", [
  "--headless=new", "--disable-gpu", "--enable-unsafe-swiftshader", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank",
], { windowsHide: true, stdio: "ignore" });
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
let socket;
try {
  let pages;
  for (let i = 0; i < 50; i++) {
    try { pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()); break; }
    catch { await pause(200); }
  }
  assert.ok(pages, "Chrome did not start");
  socket = new WebSocket(pages.find(page => page.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0;
  const pending = new Map(), errors = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) pending.get(message.id)?.(message);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.text);
  });
  async function send(method, params = {}) {
    const id = ++sequence;
    const message = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, result => { clearTimeout(timer); pending.delete(id); resolve(result); });
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (message.error) throw new Error(JSON.stringify(message.error));
    return message.result;
  }
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await pause(100); }
    throw new Error(`Timed out waiting for ${expression}`);
  }
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (window.top === window) {
    localStorage.clear(); sessionStorage.clear();
    window.__qa = { initializations: 0, requests: 0, aborted: 0, fastTimeout: false };
    const nativeTimer = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...args) => nativeTimer(fn, ms === 8000 || ms === 20000 && __qa.fastTimeout ? 30 : ms, ...args);
    window.google = { accounts: { id: {
      initialize(config) { __qa.initializations++; __qa.callback = config.callback; },
      renderButton(host) { host.appendChild(document.createElement('iframe')); }
    } } };
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, options = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
      if (url.pathname === '/health') {
        const healthy = () => new Response(JSON.stringify({ok:true}), { headers: {'Content-Type':'application/json'} });
        if (location.search.includes('qa=startup')) return new Promise((resolve,reject) => {
          options.signal.addEventListener('abort', () => reject(new DOMException('Aborted','AbortError')));
          __qa.releaseHealth = () => resolve(healthy());
        });
        return Promise.resolve(healthy());
      }
      if (url.pathname === '/api/auth/google') {
        __qa.requests++;
        return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => { __qa.aborted++; reject(new DOMException('Aborted', 'AbortError')); });
          __qa.finish = (status = 200, data = { token: 'qa-only', user: { email: 'qa@example.test' } }) => resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
        });
      }
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/map/')) return Promise.resolve(new Response(JSON.stringify({ results: [], points: [], subscriptions: [] }), { headers: { 'Content-Type': 'application/json' } }));
      return nativeFetch(input, options);
    };
    }
  ` });
  async function loginPage() {
    await send("Page.navigate", { url: base + "/login" });
    await until("Boolean(window.__qa?.callback && document.querySelector('.auth-google iframe'))");
  }

  await loginPage();
  await evaluate("void __qa.callback({credential:'qa-credential'})");
  await until("document.querySelector('.auth-google').getAttribute('aria-busy') === 'true'");
  await evaluate("history.pushState({}, '', '/login?qa=rerender'); dispatchEvent(new PopStateEvent('popstate'))");
  await evaluate("import('/src/i18n/store.js').then(module => module.setLanguage('en'))");
  await evaluate("void __qa.callback({credential:'duplicate'})");
  await until("document.querySelector('.auth-google [role=status]')?.textContent.includes('slowly')");
  assert.deepEqual(await evaluate("[__qa.initializations, __qa.requests]"), [1, 1]);
  await evaluate("__qa.finish()");
  await until("Boolean(localStorage.getItem('va_session'))");
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('va_session')).user.email"), "qa@example.test");
  console.log("PASS: pending sign-in survives parent renders and language changes; duplicate ignored");

  await loginPage();
  await evaluate("void __qa.callback({credential:'qa-credential'})");
  await until("Boolean(__qa.finish)");
  await evaluate("__qa.finish(503, {detail:'Google verification temporarily unavailable'})");
  await until("document.querySelector('.auth-error')?.textContent.includes('temporarily unavailable')");
  await until("document.querySelector('.auth-google').getAttribute('aria-busy') === 'false'");
  await evaluate("void __qa.callback({credential:'retry'})");
  assert.equal(await evaluate("__qa.requests"), 2);
  await evaluate("__qa.finish()");
  await until("Boolean(localStorage.getItem('va_session'))");
  console.log("PASS: verification failure is visible and a fresh Google sign-in can succeed");

  await loginPage();
  await evaluate("__qa.fastTimeout = true; void __qa.callback({credential:'stalled'})");
  await until("document.querySelector('.auth-error')?.textContent.includes('quá nhiều thời gian')");
  assert.deepEqual(await evaluate("[__qa.requests, __qa.aborted, localStorage.getItem('va_session')]"), [1, 1, null]);
  console.log("PASS: stalled backend ends with an error, without automatic POST retries");

  await loginPage();
  await evaluate("void __qa.callback({credential:'leave-page'})");
  await until("__qa.requests === 1");
  await evaluate("history.pushState({}, '', '/'); dispatchEvent(new PopStateEvent('popstate'))");
  await until("__qa.aborted === 1");
  assert.equal(await evaluate("localStorage.getItem('va_session')"), null);
  console.log("PASS: leaving login cancels verification without applying a stale session");

  await send("Page.navigate", { url: base + "/login?qa=startup" });
  await until("Boolean(window.__qa?.callback && __qa.releaseHealth)");
  await evaluate("void __qa.callback({credential:'cold-start'})");
  await until("Boolean(document.querySelector('.backend-status'))");
  assert.equal(await evaluate("__qa.requests"), 0);
  await evaluate("__qa.releaseHealth()");
  await until("__qa.requests === 1");
  await evaluate("__qa.finish()");
  await until("Boolean(localStorage.getItem('va_session'))");
  console.log("PASS: startup banner explains the wait and credentials are posted only after health succeeds");

  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: base + "/" });
  await until("document.querySelector('.world-open') && document.querySelector('.guardian-scene-images img')?.complete");
  assert.equal(await evaluate("performance.getEntriesByType('resource').some(entry => entry.name.includes('journeyScene'))"), false);
  assert.equal(await evaluate("document.querySelectorAll('.guardian-scene-images img[src]').length"), 1);
  assert.equal(await evaluate("document.querySelector('.guardian-scene-images img').currentSrc.includes('/images/responsive/')"), true);
  await evaluate("document.querySelector('.world-open').click()");
  await until("performance.getEntriesByType('resource').some(entry => entry.name.includes('journeyScene'))");
  await until("document.querySelector('.world-viewport canvas') && document.querySelector('.journey-landscape').dataset.ready === 'true'");
  assert.equal(await evaluate("document.querySelector('.world-dialog').open"), true);
  await evaluate("document.querySelector('.world-exit').click()");
  await until("!document.querySelector('.world-dialog').open && !document.querySelector('.world-viewport canvas')");
  assert.deepEqual(errors, []);
  console.log("PASS: mobile loads responsive hero only; 3D loads on demand and releases on close");
} finally {
  socket?.close();
  chrome.kill();
}
