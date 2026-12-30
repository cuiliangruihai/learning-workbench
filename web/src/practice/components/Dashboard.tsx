import React, { useEffect, useRef, useState } from "react";
import { History, PenTool, Plus, RefreshCw, Settings, Wifi } from "lucide-react";
import { useSlidingIndicator } from "@/design-system";
import { formatDuration, formatRelativeTime } from "../labels";
import type {
  BootstrapPayload,
  DataSourceMode,
  PracticeSettings,
  PracticeStrategy,
  QuestionItem,
  QuestionType,
} from "../types";
import { interleaveQuestions } from "../drill";
import { RoadmapPanel } from "./RoadmapPanel";
import type { RemoteNavigationCommand } from "../useRemoteNavigation";

type NavTab = "drill" | "settings";

interface DashboardProps {
  data: BootstrapPayload;
  source: DataSourceMode;
  refreshing: boolean;
  roadmapResetKey?: number;
  initialSubject?: string | null;
  roadmapNavigation?: RemoteNavigationCommand | null;
  onRoadmapNavigationHandled?: (id: string) => void;
  onSwitchSource: (next: DataSourceMode) => void;
  onResetMock: () => void;
  onRefresh: () => void;
  onStartSession: (
    mode: PracticeStrategy,
    label: string,
    questions: QuestionItem[],
    hasFilter?: boolean,
    options?: { skipAutoFsrs?: boolean },
  ) => void;
  onOpenCreate: (initialKind?: QuestionType, initialSubject?: string) => void;
  onOpenKnowledge?: (title: string) => void;
  onUpdateSettings: (patch: Partial<PracticeSettings>) => void;
  onPrefetchSession?: () => void;
}

export const Dashboard: React.FC<DashboardProps> = ({
  data,
  source,
  refreshing,
  roadmapResetKey = 0,
  initialSubject,
  roadmapNavigation,
  onRoadmapNavigationHandled,
  onSwitchSource,
  onResetMock,
  onRefresh,
  onStartSession,
  onOpenCreate,
  onOpenKnowledge,
  onUpdateSettings,
  onPrefetchSession,
}) => {
  const [tab, setTab] = useState<NavTab>("drill");
  const [selectedSubject, setSelectedSubject] = useState<string>(() => initialSubject ?? "");
  const navRef = useRef<HTMLElement | null>(null);
  const sourceSwitchRef = useRef<HTMLDivElement | null>(null);
  const navGlider = useSlidingIndicator(navRef, tab, {
    selector: ".pw-nav-btn[aria-current='page']",
    axis: "x",
  });
  const sourceGlider = useSlidingIndicator(sourceSwitchRef, source, {
    selector: ".pw-source-btn[aria-pressed='true']",
  });

  const subjectsList = Array.isArray(data.subjects) ? data.subjects : [];
  const questionsList = Array.isArray(data.questions) ? data.questions : [];

  useEffect(() => {
    setSelectedSubject(initialSubject ?? "");
    if (initialSubject) {
      setTab("drill");
    }
  }, [initialSubject]);

  useEffect(() => {
    if (roadmapNavigation) {
      setTab("drill");
    }
  }, [roadmapNavigation]);

  useEffect(() => {
    if (selectedSubject && !subjectsList.some((s) => s.subject === selectedSubject)) {
      setSelectedSubject("");
    }
  }, [subjectsList, selectedSubject]);

  const openCreate = () =>
    tab !== "drill" ? onOpenCreate() : onOpenCreate(undefined, selectedSubject || undefined);

  return (
    <div className="pw-shell" data-testid="practice-dashboard">
      <header className="pw-topbar">
        <nav
          ref={navRef}
          className={`pw-nav wb-sliding-track ${navGlider.visible ? "has-glider" : ""}`}
          aria-label="练习器导航"
        >
          {navGlider.visible && (
            <span
              className={`pw-nav-glider wb-sliding-pill ${navGlider.animated ? "is-animated" : ""}`}
              style={navGlider.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            className="pw-nav-btn"
            aria-current={tab === "drill" ? "page" : undefined}
            onClick={() => setTab("drill")}
          >
            <span>题库刷题</span>
          </button>
          <button
            type="button"
            className="pw-nav-btn"
            aria-current={tab === "settings" ? "page" : undefined}
            onClick={() => setTab("settings")}
          >
            <span>设置</span>
          </button>
        </nav>

        <div className="pw-topbar-actions">
          <div
            ref={sourceSwitchRef}
            className={`pw-source-switch wb-sliding-track ${sourceGlider.visible ? "has-glider" : ""}`}
            role="group"
            aria-label="切换数据源"
          >
            {sourceGlider.visible && (
              <span
                className={`pw-source-glider wb-sliding-pill ${sourceGlider.animated ? "is-animated" : ""}`}
                style={sourceGlider.style}
                aria-hidden="true"
              />
            )}
            <button
              type="button"
              className="pw-source-btn"
              aria-pressed={source === "mock"}
              onClick={() => {
                setSelectedSubject("");
                onSwitchSource("mock");
              }}
            >
              <span>模拟演练库</span>
            </button>
            <button
              type="button"
              className="pw-source-btn"
              aria-pressed={source === "vault"}
              onClick={() => {
                setSelectedSubject("");
                onSwitchSource("vault");
              }}
            >
              <span>真实题库</span>
            </button>
          </div>

          {source === "vault" ? (
            <button type="button" className="pw-btn pw-btn-primary pw-btn-sm" onClick={openCreate}>
              <Plus size={15} />
              <span>录入新题</span>
            </button>
          ) : null}
          <button
            type="button"
            className="pw-icon-btn"
            onClick={onRefresh}
            title="重新扫描题库"
            aria-label="重新扫描题库"
            disabled={refreshing}
          >
            <RefreshCw size={16} className={refreshing ? "pw-spin" : ""} />
          </button>
        </div>
      </header>

      <main className="pw-main">
        {/* === TAB 1: DRILL & OVERVIEW === */}
        {tab === "drill" ? (
          <>
            {questionsList.length === 0 ? (
              <div className="pw-empty-box">
                <p>题库中暂无题目。</p>
                {source === "vault" && (
                  <button
                    type="button"
                    className="pw-btn pw-btn-primary pw-btn-sm"
                    onClick={openCreate}
                  >
                    <Plus size={14} /> 录入第一道题
                  </button>
                )}
              </div>
            ) : null}

            {source === "mock" ? (
              <section className="pw-mock-banner">
                <div className="pw-btn-row">
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-sm"
                    disabled={!questionsList.length}
                    onPointerDown={onPrefetchSession}
                    onClick={() => {
                      const sample = interleaveQuestions(
                        interleaveQuestions(questionsList, "subject"),
                        "kind",
                      ).slice(0, 6);
                      onStartSession("drill", "题型体验", sample, true);
                    }}
                  >
                    体验 {Math.min(6, questionsList.length)} 题
                  </button>
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-sm"
                    onClick={onResetMock}
                    disabled={refreshing}
                  >
                    重置模拟进度
                  </button>
                </div>
              </section>
            ) : null}

            <RoadmapPanel
              source={source}
              questions={questionsList}
              resetSignal={roadmapResetKey}
              navigationRequest={roadmapNavigation}
              onNavigationHandled={onRoadmapNavigationHandled}
              onStartMilestone={(milestone, matched) =>
                onStartSession("drill", milestone.title, matched, true, { skipAutoFsrs: true })
              }
              onOpenKnowledge={onOpenKnowledge}
              onPrefetchSession={onPrefetchSession}
            />
          </>
        ) : null}

        {/* === TAB 2: HISTORY & SETTINGS === */}
        {tab === "settings" ? (
          <section className="pw-settings-grid">
            <div className="pw-card">
              <div className="pw-card-subhead">
                <h3>
                  <Settings size={16} /> 练习规则与显示设置
                </h3>
              </div>

              <div className="pw-setting-rows">
                <label className="pw-setting-row">
                  <div>
                    <strong>自动将错题加入记忆卡</strong>
                  </div>
                  <input
                    type="checkbox"
                    checked={data.state.settings.autoEnqueueMistakes}
                    onChange={(e) => onUpdateSettings({ autoEnqueueMistakes: e.target.checked })}
                  />
                </label>

                <label className="pw-setting-row">
                  <div>
                    <strong>显示题目来源标签</strong>
                  </div>
                  <input
                    type="checkbox"
                    checked={data.state.settings.showSourceBadge}
                    onChange={(e) => onUpdateSettings({ showSourceBadge: e.target.checked })}
                  />
                </label>

                <div className="pw-setting-row">
                  <div>
                    <strong>FSRS 评分按钮档位</strong>
                  </div>
                  <div className="pw-pill-row">
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.ratingMode === "two" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ ratingMode: "two" })}
                    >
                      两档
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.ratingMode === "four" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ ratingMode: "four" })}
                    >
                      四档
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="pw-card">
              <div className="pw-card-subhead">
                <h3>
                  <PenTool size={16} /> 手绘板与书写习惯
                </h3>
              </div>

              <div className="pw-setting-rows">
                <div className="pw-setting-row">
                  <div>
                    <strong>手写工作区布局</strong>
                  </div>
                  <div className="pw-pill-row">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.handedness ?? "right") === "right" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ handedness: "right" })}
                    >
                      右手
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.handedness === "left" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ handedness: "left" })}
                    >
                      左手
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>防误触与输入模式</strong>
                  </div>
                  <div className="pw-pill-row">
                    {(
                      [
                        ["auto", "自动"],
                        ["pen-only", "仅笔"],
                        ["all", "全部"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`pw-chip ${(data.state.settings.penOnlyMode ?? "auto") === val ? "is-active" : ""}`}
                        onClick={() => onUpdateSettings({ penOnlyMode: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>手写笔侧键功能</strong>
                  </div>
                  <div className="pw-pill-row">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.barrelAction ?? "eraser") === "eraser" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ barrelAction: "eraser" })}
                    >
                      橡皮
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.barrelAction === "pan" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ barrelAction: "pan" })}
                    >
                      平移
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>蓝牙小板稳笔防抖</strong>
                  </div>
                  <div className="pw-pill-row">
                    {(
                      [
                        ["off", "关闭"],
                        ["light", "轻度"],
                        ["smooth", "小板加强"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`pw-chip ${(data.state.settings.inkStabilizer ?? "smooth") === val ? "is-active" : ""}`}
                        onClick={() => onUpdateSettings({ inkStabilizer: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>演草纸大小</strong>
                  </div>
                  <div className="pw-pill-row">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.inkSheetMode ?? "fit") === "fit" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ inkSheetMode: "fit" })}
                    >
                      铺满书写区
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.inkSheetMode === "physical" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ inkSheetMode: "physical" })}
                    >
                      1:1 实体尺寸
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>手绘板摆放方向</strong>
                  </div>
                  <div className="pw-pill-row">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.tabletOrientation ?? "landscape") === "landscape" ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ tabletOrientation: "landscape" })}
                    >
                      正常横放
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.tabletOrientation === "portrait" && (data.state.settings.tabletPortraitRotation ?? 90) === 90 ? "is-active" : ""}`}
                      onClick={() =>
                        onUpdateSettings({
                          tabletOrientation: "portrait",
                          tabletPortraitRotation: 90,
                        })
                      }
                    >
                      竖放 · 线朝上
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.tabletOrientation === "portrait" && data.state.settings.tabletPortraitRotation === 270 ? "is-active" : ""}`}
                      onClick={() =>
                        onUpdateSettings({
                          tabletOrientation: "portrait",
                          tabletPortraitRotation: 270,
                        })
                      }
                    >
                      竖放 · 线朝下
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>自动锁在演草纸内</strong>
                  </div>
                  <div className="pw-pill-row">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.otdAutoLock ?? true) ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ otdAutoLock: true })}
                    >
                      开启
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.otdAutoLock === false ? "is-active" : ""}`}
                      onClick={() => onUpdateSettings({ otdAutoLock: false })}
                    >
                      关闭
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>默认演草纸样式</strong>
                  </div>
                  <div className="pw-pill-row">
                    {(
                      [
                        ["dot", "点阵"],
                        ["grid", "方格"],
                        ["ruled", "横线"],
                        ["blank", "空白"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`pw-chip ${(data.state.settings.defaultPaper ?? "dot") === val ? "is-active" : ""}`}
                        onClick={() => onUpdateSettings({ defaultPaper: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="pw-setting-row">
                  <div>
                    <strong>纸面显示题干</strong>
                  </div>
                  <input
                    type="checkbox"
                    checked={data.state.settings.inkStemOnPaper ?? true}
                    onChange={(e) => onUpdateSettings({ inkStemOnPaper: e.target.checked })}
                  />
                </label>
              </div>
            </div>

            <div className="pw-card">
              <div className="pw-card-subhead">
                <h3>
                  <Wifi size={16} /> 数据位置与 iPad / 局域网访问
                </h3>
              </div>
              <div className="pw-info-kv">
                <div>
                  <span>题库目录</span>
                  <code>{data.server.vaultDir}/check</code>
                </div>
                <div>
                  <span>状态文件</span>
                  <code>{data.server.statePath}</code>
                </div>
                <div>
                  <span>当前监听</span>
                  <code>
                    http://{data.server.host}:{data.server.port}
                  </code>
                </div>
                <div>
                  <span>局域网 / iPad 地址</span>
                  {data.server.lanUrls.length > 0 ? (
                    <code>{data.server.lanUrls.join("  /  ")}</code>
                  ) : (
                    <code>仅本机</code>
                  )}
                </div>
              </div>
            </div>

            <div className="pw-card pw-span-2">
              <div className="pw-card-subhead">
                <h3>
                  <History size={16} /> 最近练习记录
                </h3>
              </div>
              {data.state.sessions.length === 0 ? (
                <p className="pw-muted">暂无记录</p>
              ) : (
                <div className="pw-list-rows">
                  {data.state.sessions.slice(0, 15).map((s) => {
                    const acc = s.total ? Math.round((s.correct / s.total) * 100) : 0;
                    return (
                      <div key={s.id} className="pw-list-row">
                        <div className="pw-list-row-main">
                          <span className={`pw-mode-tag is-${s.mode}`}>
                            {s.mode === "fsrs" ? "FSRS" : "练习"}
                          </span>
                          <strong>{s.label}</strong>
                          <span className="pw-muted">
                            {formatRelativeTime(s.timestamp)} / {formatDuration(s.durationMs)}
                          </span>
                        </div>
                        <div className="pw-pill-row">
                          <span className="pw-pill-good">对 {s.correct}</span>
                          {s.partial > 0 ? (
                            <span className="pw-pill-warn">部分 {s.partial}</span>
                          ) : null}
                          {s.wrong > 0 ? <span className="pw-pill-bad">错 {s.wrong}</span> : null}
                          <span className="pw-pill-subtle">{acc}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
};
