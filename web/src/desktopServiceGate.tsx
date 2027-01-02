import { useEffect, useState, type ReactNode } from "react";
import { isTauriRuntime } from "@/contracts/ipc";
import { ensureDesktopServiceReady } from "@/contracts/serviceOrigin";
import "./desktopServiceGate.css";

export function DesktopServiceGate({ children }: { children: ReactNode }) {
  const [serviceReady, setServiceReady] = useState(() => !isTauriRuntime());

  useEffect(() => {
    if (serviceReady) return;
    let active = true;
    void ensureDesktopServiceReady()
      .catch((error) => {
        console.warn("无法启动本地工作台服务", error);
      })
      .finally(() => {
        if (active) setServiceReady(true);
      });
    return () => {
      active = false;
    };
  }, [serviceReady]);

  if (!serviceReady) {
    return (
      <div className="mw-service-boot" role="status" aria-live="polite">
        正在启动本地服务…
      </div>
    );
  }
  return <>{children}</>;
}
