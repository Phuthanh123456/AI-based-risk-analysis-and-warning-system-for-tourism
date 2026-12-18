import { useEffect, useState, useSyncExternalStore } from "react";
import { backendGate, getBackendState, subscribeBackend } from "../backendAvailability";
import { useLanguage } from "../i18n";
import "./BackendStatus.css";

export default function BackendStatus() {
  const state = useSyncExternalStore(subscribeBackend, getBackendState, () => "idle");
  const [visible, setVisible] = useState(false);
  const vi = useLanguage() === "vi";
  useEffect(() => {
    if (state !== "checking") return;
    const timer = setTimeout(() => setVisible(true), 1200);
    return () => clearTimeout(timer);
  }, [state]);
  if (state !== "unavailable" && (state !== "checking" || !visible)) return null;
  return <aside className="backend-status" role="status" aria-live="polite">
    <span>{state === "checking"
      ? (vi ? "Đang kết nối máy chủ. Lần truy cập đầu có thể cần khoảng một phút…" : "Connecting to the server. Your first visit may take about a minute…")
      : (vi ? "Máy chủ hiện chưa phản hồi. Bạn có thể thử kết nối lại." : "The server is not responding yet. You can try connecting again.")}</span>
    {state === "unavailable" && <button type="button" onClick={() => { void backendGate.retry().catch(() => {}); }}>{vi ? "Kết nối lại" : "Reconnect"}</button>}
  </aside>;
}
