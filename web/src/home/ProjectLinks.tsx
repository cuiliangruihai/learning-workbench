import React, { useId, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpenCheck,
  Calculator,
  Monitor,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { classifyErrorKind, smallCountBucket, trackEvent } from "@/analytics";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import { isCoarsePointer, restoreFocus } from "@/design-system";
import { projectIds, projectNames, request, type Connections, type Projects } from "./projects";
import "./projects.css";

const icons = { english: BookOpenCheck, math: Calculator, computer: Monitor };
const labels = {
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

function validateUrlField(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "填写以 http:// 或 https:// 开头的网址。";
    }
    return "";
  } catch {
    return "网址格式无效，检查后重新输入。";
  }
}

export const ProjectLinks = React.memo(function ProjectLinks({
  states,
  checking,
  refresh,
  recordManualRefresh,
}: Projects) {
  const failed = projectIds.filter((id) => states[id]?.availability.status === "error");
  const readVersion = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const fieldRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const settingsSessionRef = useRef<SettingsSession | null>(null);
  const baseId = useId();
  const [draft, setDraft] = useState<Connections | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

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
    if (error) setError("");
    if (fieldErrors[fieldKey]) {
      setFieldErrors((prev) => ({ ...prev, [fieldKey]: validateUrlField(nextValue) }));
    }
  }

  function handleFieldBlur(fieldKey: string, value: string) {
    const msg = validateUrlField(value);
    setFieldErrors((prev) => (prev[fieldKey] === msg ? prev : { ...prev, [fieldKey]: msg }));
  }

  async function configure() {
    if (busy && draft === null && dialog.current?.open) return;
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
    setFieldErrors({});
    setDraft(null);
    setBusy(true);
    dialog.current?.showModal();
    dialog.current?.focus({ preventScroll: true });
    try {
      const next = await request<Connections>("/api/config");
      if (version === readVersion.current) {
        if (settingsSessionRef.current) {
          settingsSessionRef.current.initialFields = extractConnectionFields(next);
          settingsSessionRef.current.configuredCount = countConfiguredProjects(next);
        }
        setDraft(next);
        if (!isCoarsePointer()) {
          window.requestAnimationFrame(() => {
            if (dialog.current?.open && document.activeElement === dialog.current) {
              fieldRefs.current["english.url"]?.focus({ preventScroll: true });
            }
          });
        }
      }
    } catch (err) {
      if (version === readVersion.current) {
        if (settingsSessionRef.current) {
          settingsSessionRef.current.errorCount += 1;
        }
        setError("无法读取连接设置，启动工作台服务后重试。");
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
    if (busy) return;
    if (!draft) {
      void configure();
      return;
    }
    const orderedFields: Array<[string, string]> = [
      ["english.url", draft.projects.english.url],
      ["english.apiUrl", draft.projects.english.apiUrl],
      ["math.url", draft.projects.math.url],
      ["computer.url", draft.projects.computer.url],
    ];
    const nextErrors: Record<string, string> = {};
    let firstInvalidKey: string | null = null;
    for (const [key, value] of orderedFields) {
      const msg = validateUrlField(value);
      nextErrors[key] = msg;
      if (msg && !firstInvalidKey) firstInvalidKey = key;
    }
    if (firstInvalidKey) {
      setFieldErrors(nextErrors);
      fieldRefs.current[firstInvalidKey]?.focus();
      return;
    }
    const trimmedDraft: Connections = {
      ...draft,
      projects: {
        english: {
          url: draft.projects.english.url.trim(),
          apiUrl: draft.projects.english.apiUrl.trim(),
        },
        math: { url: draft.projects.math.url.trim() },
        computer: { url: draft.projects.computer.url.trim() },
      },
    };
    setDraft(trimmedDraft);
    setBusy(true);
    setError("");
    try {
      await request("/api/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(trimmedDraft),
      });
      const configuredCount = countConfiguredProjects(trimmedDraft);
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
      const msg =
        err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message
          : "无法保存连接设置，检查工作台服务后重试。";
      setError(msg);
      trackEvent("connection_settings_failed", {
        stage: "save",
        error_kind: classifyErrorKind(err),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mw-projects" aria-label="学习项目">
      <div className="mw-todo-section-head">
        <h2>学习项目</h2>
        <div className="mw-section-actions">
          <button
            type="button"
            className="mw-ghost-icon-btn"
            aria-label="刷新项目状态"
            title="刷新项目状态"
            aria-disabled={checking || undefined}
            aria-busy={checking || undefined}
            onClick={() => {
              if (checking) return;
              recordManualRefresh("home");
              void refresh(false, "manual");
            }}
          >
            <RefreshCw
              size={14}
              aria-hidden="true"
              className={checking ? "mw-spin-once" : undefined}
            />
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
              ref={settingsBtnRef}
              className="mw-project-settings"
              type="button"
              onClick={configure}
            >
              <Settings2 size={14} aria-hidden="true" />
              连接设置
            </button>
          )}
        </div>
      </div>
      <div className="mw-project-links">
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
                {!available && <small>{status ? labels[status] : "检查中…"}</small>}
              </span>
              {available && <ArrowUpRight size={14} aria-hidden="true" />}
            </a>
          );
        })}
      </div>
      {failed.length > 0 && (
        <small role="alert">
          {failed.map((id) => projectNames[id]).join("、")}
          项目检查失败，确认工作台服务已启动后刷新重试。
        </small>
      )}
      {projectIds.map((id) => {
        const availability = states[id]?.availability;
        if (!availability || !["offline", "mismatch"].includes(availability.status)) return null;
        return (
          <small key={id}>
            {projectNames[id]}，{availability.message}
          </small>
        );
      })}
      <dialog
        ref={dialog}
        tabIndex={-1}
        className="mw-connections"
        aria-labelledby={`${baseId}-heading`}
        onClick={(e) => {
          if (e.target === dialog.current && !busy) {
            dialog.current.close();
          }
        }}
        onClose={() => {
          finalizeSettingsSession("cancelled");
          window.requestAnimationFrame(() => restoreFocus(settingsBtnRef.current));
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <form noValidate onSubmit={save} className="mw-connections-form">
          <h2 id={`${baseId}-heading`}>连接设置</h2>
          {draft
            ? projectIds.map((id) => {
                const urlKey = `${id}.url`;
                const urlErrId = `${baseId}-${id}-url-err`;
                const urlErr = fieldErrors[urlKey];
                const apiErrId = `${baseId}-english-api-err`;
                const apiErr = fieldErrors["english.apiUrl"];
                return (
                  <div key={id}>
                    <label>
                      {projectNames[id]}网址
                      <input
                        ref={(el) => {
                          fieldRefs.current[urlKey] = el;
                        }}
                        type="url"
                        inputMode="url"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={draft.projects[id].url}
                        placeholder="http://127.0.0.1:5173"
                        aria-invalid={urlErr ? true : undefined}
                        aria-describedby={urlErrId}
                        onBlur={(e) => handleFieldBlur(urlKey, e.target.value)}
                        onChange={(e) =>
                          updateDraftField(
                            {
                              ...draft,
                              projects: {
                                ...draft.projects,
                                [id]: { ...draft.projects[id], url: e.target.value },
                              },
                            },
                            urlKey,
                            e.target.value,
                          )
                        }
                      />
                      <span
                        id={urlErrId}
                        className={`wb-field-feedback${urlErr ? " is-error" : ""}`}
                        role={urlErr ? "alert" : undefined}
                      >
                        {urlErr ?? ""}
                      </span>
                    </label>
                    {id === "english" && (
                      <label>
                        英语 API 根地址
                        <input
                          ref={(el) => {
                            fieldRefs.current["english.apiUrl"] = el;
                          }}
                          type="url"
                          inputMode="url"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          placeholder="http://127.0.0.1:8000"
                          value={draft.projects.english.apiUrl}
                          aria-invalid={apiErr ? true : undefined}
                          aria-describedby={apiErrId}
                          onBlur={(e) => handleFieldBlur("english.apiUrl", e.target.value)}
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
                        <span
                          id={apiErrId}
                          className={`wb-field-feedback${apiErr ? " is-error" : ""}`}
                          role={apiErr ? "alert" : undefined}
                        >
                          {apiErr ?? ""}
                        </span>
                      </label>
                    )}
                  </div>
                );
              })
            : busy && <p>正在读取设置…</p>}
          <p
            className={`wb-field-feedback mw-connections-status${error ? " is-error" : ""}`}
            role={error ? "alert" : undefined}
          >
            {error}
          </p>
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
            <button
              type="submit"
              className="mw-primary-btn"
              aria-disabled={!draft || busy || undefined}
              aria-busy={busy || undefined}
            >
              <span className={`wb-btn-label-stack${busy ? " is-pending" : ""}`}>
                <span className="wb-btn-label-idle">保存并检查</span>
                {busy && <span className="wb-btn-spinner" aria-hidden="true" />}
              </span>
            </button>
          </footer>
        </form>
      </dialog>
    </section>
  );
});
