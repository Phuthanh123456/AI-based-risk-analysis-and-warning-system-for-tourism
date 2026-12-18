// Keep relative URLs in local development so Vite's proxy is used. In a
// production build, point this at the deployed FastAPI service. This keeps the
// frontend independent from short-lived Railway/Render domains.
import { backendGate } from "./backendAvailability.js";
export const API_BASE = (import.meta.env?.VITE_API_BASE_URL || "").replace(/\/+$/, "");

function _url(path) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${normalizedPath}`;
}

async function _handleResponse(r) {
  const data = await r.json().catch((error) => {
    if (error.name === "AbortError") throw error;
    return {};
  });
  if (!r.ok) {
    const msg =
      data?.detail ||
      data?.message ||
      data?.error ||
      `Server returned ${r.status} ${r.statusText}`;
    throw new Error(msg);
  }
  return data;
}

function _networkError(networkErr) {
  const server = API_BASE || "backend local (http://127.0.0.1:8000)";
  return new Error(
    `Không kết nối được server ${server}. Vui lòng kiểm tra backend đang chạy (${networkErr.message}).`
  );
}

async function request(path, options, { timeoutMs = 45000, timeoutMessage, signal } = {}) {
  // Wake the backend using a shared read-only probe before sending a mutation.
  // Endpoint deadlines start once the backend is ready. POSTs are never retried.
  if (path !== "/health") await backendGate.wait(signal);
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let response;
  try {
    response = await fetch(_url(path), { ...options, signal: controller.signal });
    return await _handleResponse(response);
  } catch (error) {
    if (timedOut) {
      throw new Error(timeoutMessage || "Tra cứu mất quá nhiều thời gian. Vui lòng thử lại sau ít phút.");
    }
    if (controller.signal.aborted) throw error;
    if (!response) { backendGate.invalidate(); throw _networkError(error); }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function apiGoogleLogin(credential, signal) {
  // Readiness has its own cold-start budget. Bound verification once ready,
  // and never retry a POST that also records a successful login event.
  return request("/api/auth/google", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ credential }),
  }, {
    signal,
    timeoutMs: 20000,
    timeoutMessage: "Đăng nhập Google mất quá nhiều thời gian. Vui lòng thử lại.",
  });
}

export async function apiGet(path, token) {
  return request(path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

export async function apiPost(path, body, token) {
  return request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
}

export async function apiDelete(path, token) {
  return request(path, {
    method: "DELETE",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}
