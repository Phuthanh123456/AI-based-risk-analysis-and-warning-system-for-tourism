import { useEffect, useRef, useState } from "react";
import { apiGoogleLogin } from "../api";
import { loadGoogle } from "./googleIdentity";
import { backendGate } from "../backendAvailability";

import { useLanguage } from "../i18n/index.js";

export default function GoogleLoginButton({ onLogin, onError }) {
  const language = useLanguage();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const container = useRef(null);
  const handlers = useRef({ onLogin, onError, language });
  const pending = useRef(null);
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

  useEffect(() => {
    if (!clientId) return;
    const controller = new AbortController();
    void backendGate.wait(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [clientId]);

  // Parent renders change onLogin's identity. Keep the current handler without
  // reinitializing Google or invalidating an in-flight credential callback.
  useEffect(() => { handlers.current = { onLogin, onError, language }; }, [onLogin, onError, language]);
  useEffect(() => {
    if (!clientId) return;
    let active = true;
    loadGoogle().then(() => {
      if (!active) return;
      const id = window.google.accounts.id;
      id.initialize({ client_id: clientId, auto_select: false, button_auto_select: false, callback: async ({ credential }) => {
        if (!active || pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        setSlow(false);
        handlers.current.onError("");
        try {
          if (!credential) throw new Error(handlers.current.language === "vi" ? "Google chưa trả thông tin đăng nhập. Vui lòng thử lại." : "Google did not return a credential. Please try again.");
          const result = await apiGoogleLogin(credential, controller.signal);
          if (!result.token || !result.user?.email) throw new Error(handlers.current.language === "vi" ? "Phản hồi đăng nhập không hợp lệ. Vui lòng thử lại." : "Invalid sign-in response. Please try again.");
          if (active) handlers.current.onLogin({ email: result.user.email, token: result.token, isAdmin: result.user.is_admin === true });
        } catch (error) {
          if (active && !controller.signal.aborted) handlers.current.onError(error.message);
        } finally {
          if (pending.current === controller) pending.current = null;
          if (active) setBusy(false);
        }
      } });
      setSdkReady(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      pending.current?.abort();
      pending.current = null;
    };
  }, [clientId, attempt]);

  useEffect(() => {
    if (!sdkReady) return;
    let active = true;
    const host = container.current;
    const timeout = window.setTimeout(() => { if (active) setFailed(true); }, 10000);
    const markReady = () => {
      if (!active || !host.querySelector("iframe")) return;
      window.clearTimeout(timeout);
      setFailed(false);
      setReady(true);
    };
    const buttonObserver = new MutationObserver(markReady);
    buttonObserver.observe(host, { childList: true, subtree: true });
    const render = () => {
      const width = Math.min(400, Math.floor(host.clientWidth));
      if (!active || !width || host.dataset.width === String(width)) return;
      try {
        host.replaceChildren();
        // Google only personalizes the large button. Keep the generic label.
        window.google.accounts.id.renderButton(host, { theme: "outline", size: "medium", shape: "pill", text: "signin_with", locale: language, width: String(width) });
        host.dataset.width = String(width);
        markReady();
      } catch {
        setFailed(true);
      }
    };
    delete host.dataset.width;
    render();
    const observer = new ResizeObserver(render);
    observer.observe(host);
    return () => {
      active = false;
      window.clearTimeout(timeout);
      observer.disconnect();
      buttonObserver.disconnect();
    };
  }, [sdkReady, language]);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  function retry() {
    setFailed(false);
    setReady(false);
    setSdkReady(false);
    setAttempt(value => value + 1);
  }

  const vi = language === "vi";
  return <section className="auth-google" aria-busy={busy}>
    {busy ? <>
      <button type="button" disabled>{vi ? "Đang đăng nhập Google…" : "Signing in with Google…"}</button>
      <small role="status">{slow
        ? (vi ? "Máy chủ phản hồi chậm, bạn vui lòng chờ thêm một chút…" : "The server is responding slowly. Please wait a little longer…")
        : (vi ? "Đang xác minh tài khoản Google…" : "Verifying your Google account…")}</small>
    </> : (!ready || failed) && <>
      <button type="button" disabled>{vi ? "Đăng nhập bằng Google" : "Sign in with Google"}</button>
      <small role="status">{clientId && !failed
        ? (vi ? "Đang tải Google…" : "Loading Google…")
        : (vi ? "Google hiện chưa khả dụng. Bạn có thể dùng email và mật khẩu." : "Google sign-in is currently unavailable. You can use email and password.")}</small>
      {clientId && failed && <button className="auth-google-retry" type="button" onClick={retry}>{vi ? "Thử lại Google" : "Retry Google"}</button>}
    </>}
    <div className="auth-google-slot" style={{ display: busy || failed ? "none" : undefined }}>
      <div className="auth-google-mount" ref={container} />
    </div>
  </section>;
}
