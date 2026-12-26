import { useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpenCheck,
  Calculator,
  Monitor,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { classifyErrorKind, smallCountBucket, trackEvent } from "@/analytics";
import {
  projectIds,
  projectNames,
  request,
  serviceOrigin,
  type Connections,
  type Projects,
} from "./projects";
import "./projects.css";

const icons = { english: BookOpenCheck, math: Calculator, computer: Monitor };
const labels = {
  available: "运行中",
  offline: "未连接",
  unconfigured: "待配置",
  mismatch: "地址不匹配",
  error: "检查失败",
};

interface SettingsSession {
  openedAt: number;
  initialFields: Record<string, string> | null;
  editedFields: Set<string>;
  errorCount: number;
  configuredCount: number;
}

function extractConnectionFields(connections: Connections): Record<string, string> {
  return {
    "english.url": connections.projects.english.url,
    "english.apiUrl": connections.projects.english.apiUrl,
    "math.url": connections.projects.math.url,
    "computer.url": connections.projects.computer.url,
  };
}

function countConfiguredProjects(connections: Connections): number {
  return projectIds.filter((id) => connections.projects[id].url.trim()).length;
}

export function ProjectLinks({ states, checking, refresh, recordManualRefresh }: Projects) {
  const failed = projectIds.filter((id) => states[id]?.availability.status === "error");
  const readVersion = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const settingsSessionRef = useRef<SettingsSession | null>(null);
  const [draft, setDraft] = useState<Connections | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function finalizeSettingsSession(outcome: "saved" | "cancelled", configuredOverride?: number) {
    const session = settingsSessionRef.current;
    if (!session) return;
    settingsSessionRef.current = null;
    trackEvent("connection_settings_closed", {
      outcome,
      duration_ms: Math.max(0, Math.round(performance.now() - session.openedAt)),
      configured_count: configuredOverride ?? session.configuredCount,
      edited_fields_count: session.editedFields.size,
      error_count: session.errorCount,
    });
  }

  function updateDraftField(nextDraft: Connections, fieldKey: string, nextValue: string) {
    const session = settingsSessionRef.current;
    if (session) {
      if (session.initialFields && session.initialFields[fieldKey] === nextValue) {
        session.editedFields.delete(fieldKey);
      } else {
        session.editedFields.add(fieldKey);
      }
      session.configuredCount = countConfiguredProjects(nextDraft);
    }
    setDraft(nextDraft);
  }

  async function configure() {
    const version = ++readVersion.current;
    settingsSessionRef.current = {
      openedAt: performance.now(),
      initialFields: null,
      editedFields: new Set(),
      errorCount: 0,
      configuredCount: projectIds.filter((id) => {
        const status = states[id]?.availability.status;
        return status !== undefined && status !== "unconfigured";
      }).length,
    };
    setError("");
    setDraft(null);
    setBusy(true);
    dialog.current?.showModal();
    try {
      const next = await request<Connections>("/api/config");
      if (version === readVersion.current) {
        if (settingsSessionRef.current) {
          settingsSessionRef.current.initialFields = extractConnectionFields(next);
          settingsSessionRef.current.configuredCount = countConfiguredProjects(next);
        }
        setDraft(next);
      }
    } catch (err) {
      if (version === readVersion.current) {
        if (settingsSessionRef.current) {
          settingsSessionRef.current.errorCount += 1;
        }
        setError("无法读取设置，请启动工作台服务后重试。");
        trackEvent("connection_settings_failed", {
          stage: "load",
          error_kind: classifyErrorKind(err),
        });
      }
    } finally {
      if (version === readVersion.current) setBusy(false);
    }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      await request("/api/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      });
      const configuredCount = countConfiguredProjects(draft);
      finalizeSettingsSession("saved", configuredCount);
      trackEvent("connection_settings_saved", {
        configured_count: configuredCount,
      });
      dialog.current?.close();
      void refresh(true, "settings_saved");
    } catch (err) {
      if (settingsSessionRef.current) {
        settingsSessionRef.current.errorCount += 1;
      }
      setError(err instanceof Error ? err.message : "保存失败，请重试。");
      trackEvent("connection_settings_failed", {
        stage: "save",
        error_kind: classifyErrorKind(err),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mw-todo-section" aria-label="学习项目">
      <div className="mw-todo-section-head">
        <div className="mw-todo-section-title">
          <h2>学习项目</h2>
        </div>
        <div className="mw-section-actions">
          <button
            type="button"
            className="mw-ghost-icon-btn"
            aria-label="刷新项目状态"
            title="刷新项目状态"
            disabled={checking}
            onClick={() => {
              recordManualRefresh("home");
              void refresh(false, "manual");
            }}
          >
            <RefreshCw size={14} className={checking ? "mw-spin-once" : undefined} />
          </button>
          {serviceOrigin ? (
            <a
              className="mw-project-settings"
              href={serviceOrigin}
              target="_blank"
              rel="noreferrer"
            >
              前往工作台设置
            </a>
          ) : (
            <button
              className="mw-project-settings"
              type="button"
              onClick={configure}
              disabled={busy && draft !== null}
            >
              <Settings2 size={14} />
              连接设置
            </button>
          )}
        </div>
      </div>
      <div className="mw-home-panel mw-project-links">
        {projectIds.map((id) => {
          const project = states[id];
          const status = project?.availability.status;
          const Icon = icons[id];
          const available = status === "available";
          return (
            <a
              key={id}
              className="mw-project-link"
              href={available ? project?.url : undefined}
              aria-disabled={!available}
              target="_blank"
              rel="noreferrer"
              title={available ? project?.url : project?.availability.message}
              onClick={() => {
                const englishPending = id === "english" ? project?.today?.data?.pending : undefined;
                trackEvent("project_opened", {
                  project_id: id,
                  source: "project_link",
                  status_at_click: status ?? "loading",
                  ...(englishPending !== undefined
                    ? { english_pending_bucket: smallCountBucket(englishPending) }
                    : {}),
                });
              }}
            >
              <Icon size={17} aria-hidden="true" />
              <span>
                <strong>{projectNames[id]}</strong>
                <small>{status ? labels[status] : "检查中"}</small>
              </span>
              {available && <ArrowUpRight size={14} aria-hidden="true" />}
            </a>
          );
        })}
      </div>
      {failed.length > 0 && (
        <small role="alert">
          {failed.map((id) => projectNames[id]).join("、")}
          项目检查失败，请确认工作台服务已启动后刷新重试。
        </small>
      )}
      {projectIds.map((id) => {
        const availability = states[id]?.availability;
        if (!availability || !["offline", "mismatch"].includes(availability.status)) return null;
        return (
          <small key={id}>
            {projectNames[id]} · {availability.message}
          </small>
        );
      })}
      <dialog
        ref={dialog}
        className="mw-connections"
        aria-labelledby="connection-heading"
        onClose={() => finalizeSettingsSession("cancelled")}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <form onSubmit={save}>
          <h2 id="connection-heading">连接设置</h2>
          <p>填写各项目当前的本机网址。更换网址可能看不到原来的浏览器草稿和设置。</p>
          {draft
            ? projectIds.map((id) => (
                <div key={id}>
                  <label>
                    {projectNames[id]}网址
                    <input
                      type="url"
                      value={draft.projects[id].url}
                      placeholder="未配置"
                      onChange={(e) =>
                        updateDraftField(
                          {
                            ...draft,
                            projects: {
                              ...draft.projects,
                              [id]: { ...draft.projects[id], url: e.target.value },
                            },
                          },
                          `${id}.url`,
                          e.target.value,
                        )
                      }
                    />
                  </label>
                  {id === "english" && (
                    <label>
                      英语 API 根地址
                      <input
                        type="url"
                        value={draft.projects.english.apiUrl}
                        onChange={(e) =>
                          updateDraftField(
                            {
                              ...draft,
                              projects: {
                                ...draft.projects,
                                english: { ...draft.projects.english, apiUrl: e.target.value },
                              },
                            },
                            "english.apiUrl",
                            e.target.value,
                          )
                        }
                      />
                    </label>
                  )}
                </div>
              ))
            : busy && <p>正在读取设置…</p>}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button
              type="button"
              className="mw-secondary-btn"
              onClick={() => {
                finalizeSettingsSession("cancelled");
                dialog.current?.close();
              }}
            >
              取消
            </button>
            <button className="mw-primary-btn" disabled={!draft || busy}>
              保存并检查
            </button>
          </footer>
        </form>
      </dialog>
    </section>
  );
}
