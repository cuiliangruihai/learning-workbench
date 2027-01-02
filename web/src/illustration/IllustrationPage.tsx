import { X } from "lucide-react";
import { LiveIllustration } from "./LiveIllustration";
import "./illustration.css";

export function IllustrationPage({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  return (
    <section className="mw-illustration-page" aria-label="临时图解" data-testid="illustration-page">
      <div className="mw-illustration-page-inner">
        <header className="mw-illustration-page-head">
          <div className="mw-illustration-page-title">
            <h1>临时图解</h1>
            <span className="mw-illustration-page-id">{pageId}</span>
          </div>
          <button
            type="button"
            className="mw-illustration-close-btn"
            onClick={onClose}
            data-testid="close-illustration-page"
          >
            <X size={15} aria-hidden="true" />
            <span>关闭图解</span>
          </button>
        </header>
        <LiveIllustration
          pageId={pageId}
          empty={({ withdrawn }) => (
            <p className="mw-illustration-empty">{withdrawn ? "图解已撤下" : "暂无图解"}</p>
          )}
        />
      </div>
    </section>
  );
}
