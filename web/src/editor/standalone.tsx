import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { watchSystemTheme } from "@/design-system";
import "../app.css";
import { StandaloneEditor } from "./StandaloneEditor";
import {
  parseEditorHash,
  restoreRemoteNoteSession,
  takeNote,
  type WindowSession,
} from "./windowSession";

watchSystemTheme("system");

const immediateSession = takeNote();
const parsedHash = parseEditorHash(location.hash);

function RemoteSessionLoader({ sessionId }: { sessionId: string }) {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [session, setSession] = useState<WindowSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    void restoreRemoteNoteSession(sessionId).then((restored) => {
      if (cancelled) return;
      if (restored) {
        setSession(restored);
        setStatus("ready");
      } else {
        setStatus("error");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (status === "loading") {
    return <p role="status">正在恢复会话…</p>;
  }
  if (status === "error" || !session) {
    return <p role="alert">无法连接原工作台加载笔记，回到原工作台重新拔出。</p>;
  }
  return <StandaloneEditor session={session} />;
}

createRoot(document.getElementById("root")!).render(
  immediateSession ? (
    <StandaloneEditor session={immediateSession} />
  ) : parsedHash.sessionId ? (
    <RemoteSessionLoader sessionId={decodeURIComponent(parsedHash.sessionId)} />
  ) : parsedHash.detached ? (
    <p role="alert">无法连接原工作台加载笔记，回到原工作台重新拔出。</p>
  ) : (
    <StandaloneEditor session={null} />
  ),
);
