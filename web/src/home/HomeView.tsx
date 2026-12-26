import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  BookOpenCheck,
  Check,
  GraduationCap,
  ListTodo,
  Plus,
  Trash2,
} from "lucide-react";
import type { HomeDemoSnapshot, ManualTodoItem } from "./demoData";
import type { Projects } from "./projects";
import { ProjectLinks } from "./ProjectLinks";
import "./home.css";

export interface HomeViewProps {
  snapshot: HomeDemoSnapshot;
  isDemoMode: boolean;
  manualTodos: ManualTodoItem[];
  checkedDeckPaths: readonly string[];
  projects: Projects;
  onChooseVault: () => void;
  englishChecked: boolean;
  onAddManualTodo: (text: string) => void;
  onToggleManualTodo: (id: string) => void;
  onDeleteManualTodo: (id: string) => void;
  onToggleDeckChecked: (deckPath: string) => void;
  onStartReview: (deckPath?: string) => void;
  onToggleEnglishChecked: () => void;
  onOpenEnglish: (skillKey?: string) => void;
}

function formatTodayHeading(): string {
  const now = new Date();
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;
}

const PROGRESS_RING_RADIUS = 5.5;
const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS;

export const HomeView: React.FC<HomeViewProps> = ({
  snapshot,
  isDemoMode,
  manualTodos,
  checkedDeckPaths,
  projects,
  onChooseVault,
  englishChecked,
  onAddManualTodo,
  onToggleManualTodo,
  onDeleteManualTodo,
  onToggleDeckChecked,
  onStartReview,
  onToggleEnglishChecked,
  onOpenEnglish,
}) => {
  const [draftTodo, setDraftTodo] = useState("");
  const english = projects.states.english;
  const canOpen = english?.availability.status === "available";
  const summary = english?.today?.data;
  const checkedDeckSet = useMemo(() => new Set(checkedDeckPaths), [checkedDeckPaths]);

  const deckItems = useMemo(
    () =>
      snapshot.decks.map((deck) => ({
        ...deck,
        done: deck.dueCount === 0 || checkedDeckSet.has(deck.deckPath),
      })),
    [checkedDeckSet, snapshot.decks],
  );

  const remainingCardsCount = useMemo(
    () => deckItems.reduce((sum, d) => sum + (d.done ? 0 : d.dueCount), 0),
    [deckItems],
  );

  const englishDone =
    englishChecked ||
    (summary?.pending === 0 && !summary.skills.some((skill) => skill.key === "course"));

  const progress = useMemo(() => {
    const manualDone = manualTodos.filter((t) => t.done).length;
    const decksDone = isDemoMode ? 0 : deckItems.filter((d) => d.done).length;
    const total = manualTodos.length + (isDemoMode ? 0 : deckItems.length) + (summary ? 1 : 0);
    const done = manualDone + decksDone + (summary && englishDone ? 1 : 0);
    return { done, total };
  }, [deckItems, englishDone, manualTodos, summary, isDemoMode]);

  const progressRatio = progress.total > 0 ? progress.done / progress.total : 0;
  const progressOffset = PROGRESS_RING_CIRCUMFERENCE * (1 - progressRatio);
  const allComplete = progress.total > 0 && progress.done === progress.total;
  const remainingManualCount = useMemo(
    () => manualTodos.filter((t) => !t.done).length,
    [manualTodos],
  );

  const handleSubmitTodo = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftTodo.trim();
    if (!cleaned) return;
    onAddManualTodo(cleaned);
    setDraftTodo("");
  };

  return (
    <div className="mw-home" data-testid="home-view">
      <div className="mw-home-inner">
        {/* Header */}
        <header className="mw-home-header">
          <div className="mw-home-title-block">
            <div className="mw-home-eyebrow">
              <span>{formatTodayHeading()}</span>
            </div>
            <h1>今日待办</h1>
          </div>
          <div
            className={`mw-todo-progress ${allComplete ? "is-complete" : ""}`}
            aria-label="今日完成进度"
          >
            <svg
              className="mw-progress-ring"
              width="15"
              height="15"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <circle className="mw-progress-ring-track" cx="8" cy="8" r={PROGRESS_RING_RADIUS} />
              <circle
                className="mw-progress-ring-fill"
                cx="8"
                cy="8"
                r={PROGRESS_RING_RADIUS}
                strokeDasharray={PROGRESS_RING_CIRCUMFERENCE}
                strokeDashoffset={progressOffset}
              />
            </svg>
            <span className="mw-todo-progress-text">
              已完成 <strong>{progress.done}</strong> / {progress.total}
            </span>
          </div>
        </header>

        <ProjectLinks {...projects} />

        {/* Quick Add Todo */}
        <form className="mw-todo-add-form" onSubmit={handleSubmitTodo}>
          <Plus size={15} strokeWidth={2.2} className="mw-todo-add-icon" aria-hidden="true" />
          <input
            type="text"
            className="mw-todo-add-input"
            placeholder="添加一条今日待办，回车加入列表…"
            value={draftTodo}
            onChange={(e) => setDraftTodo(e.target.value)}
            aria-label="添加今日待办"
          />
          {draftTodo.trim() && (
            <button type="submit" className="mw-todo-add-submit">
              添加
            </button>
          )}
        </form>

        {/* Block 1: Knowledge Cards Todo Component */}
        <section className="mw-todo-section" aria-label="知识卡片待刷">
          <div className="mw-todo-section-head">
            <div className="mw-todo-section-title">
              <GraduationCap size={15} className="mw-section-icon is-card" aria-hidden="true" />
              <h2>知识卡片</h2>
              {isDemoMode && (
                <span className="mw-home-badge is-demo" title="演示卡组不计入今日进度">
                  演示卡组
                </span>
              )}
              <span className="mw-section-count">
                {remainingCardsCount > 0 ? `${remainingCardsCount} 张待刷` : "已全部完成"}
              </span>
            </div>
            <div className="mw-section-actions">
              <button className="mw-project-settings" type="button" onClick={onChooseVault}>
                {isDemoMode ? "打开笔记目录" : "切换目录"}
              </button>
              {remainingCardsCount > 0 && (
                <button
                  type="button"
                  className="mw-section-cta"
                  onClick={() => onStartReview()}
                  data-testid="home-start-review"
                >
                  <span>开始刷卡</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="mw-home-panel">
            {deckItems.length === 0 ? (
              <div className="mw-home-empty">
                <p className="mw-muted">今天没有需要刷的知识卡片。</p>
              </div>
            ) : (
              <div className="mw-todo-list">
                {deckItems.map((deck) => (
                  <div
                    key={deck.deckPath}
                    className={`mw-todo-row mw-todo-row-card ${deck.done ? "is-done" : ""}`}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={deck.done}
                      aria-label={`标记卡组「${deck.displayName}」已完成`}
                      className={`mw-todo-check ${deck.done ? "is-checked" : ""}`}
                      onClick={() => onToggleDeckChecked(deck.deckPath)}
                    >
                      {deck.done && <Check size={11} strokeWidth={2.8} aria-hidden="true" />}
                    </button>

                    <button
                      type="button"
                      className="mw-todo-row-body"
                      onClick={() => onStartReview(deck.deckPath)}
                    >
                      <span className="mw-deck-row-title">
                        <strong className="mw-deck-name">{deck.displayName}</strong>
                        <span className="mw-deck-group">{deck.group}</span>
                      </span>
                      <span className="mw-todo-row-right">
                        <span className={`mw-count-pill ${deck.done ? "is-done" : ""}`}>
                          {deck.done ? "已完成" : `${deck.dueCount} 张`}
                        </span>
                        <ArrowRight size={13} className="mw-deck-arrow" aria-hidden="true" />
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Block 2: English Vocabulary Todo Component */}
        <section
          className="mw-todo-section"
          aria-label="英语单词待刷"
          data-testid="english-todo-section"
        >
          <div className="mw-todo-section-head">
            <div className="mw-todo-section-title">
              <BookOpenCheck size={15} className="mw-section-icon is-english" aria-hidden="true" />
              <h2>英语单词</h2>
              {summary && <span className="mw-source-pill is-live">词汇内化 · 实时</span>}
            </div>

            <div className="mw-section-actions">
              <button
                type="button"
                className="mw-section-cta is-english"
                onClick={() => onOpenEnglish()}
                disabled={!canOpen}
                data-testid="home-start-english"
              >
                <span>{summary?.nextAction ?? "打开英语首页"}</span>
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mw-home-panel">
            {!summary ? (
              <p className="mw-english-message">
                {english
                  ? (english.today?.message ?? "今日数据暂不可用，请刷新重试。")
                  : "正在读取今日任务…"}
              </p>
            ) : (
              <div className={`mw-english-todo-card ${englishDone ? "is-done" : ""}`}>
                <div className={`mw-todo-row mw-todo-row-english ${englishDone ? "is-done" : ""}`}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={englishDone}
                    aria-label="标记今日英语单词待刷已完成"
                    className={`mw-todo-check is-english ${englishDone ? "is-checked" : ""}`}
                    onClick={onToggleEnglishChecked}
                  >
                    {englishDone && <Check size={11} strokeWidth={2.8} aria-hidden="true" />}
                  </button>

                  <button
                    disabled={!canOpen}
                    type="button"
                    className="mw-todo-row-body"
                    onClick={() => onOpenEnglish()}
                  >
                    <span className="mw-english-main-text">
                      <strong>今日英语待刷</strong>
                      <span className="mw-english-sub">
                        {summary.total
                          ? `已练 ${summary.completed} / ${summary.total} 项 · ${summary.percent}%`
                          : "暂无计划"}
                      </span>
                      <progress
                        aria-label="今日计划完成度"
                        max={summary.total || 1}
                        value={summary.completed}
                      />
                      <span className="mw-english-sub">
                        计划新学 {summary.newCount} · 计划复习 {summary.reviewCount} · 逾期复习{" "}
                        {summary.overdue}
                      </span>
                    </span>
                    <span className="mw-todo-row-right">
                      <span className={`mw-count-pill is-english ${englishDone ? "is-done" : ""}`}>
                        {`${summary.pending} 项待练`}
                      </span>
                      <ArrowRight size={13} className="mw-deck-arrow" aria-hidden="true" />
                    </span>
                  </button>
                </div>

                {summary.skills.length > 0 && (
                  <div className="mw-english-skills" role="list" aria-label="按技能细分待刷">
                    {summary.skills.map((skill) => (
                      <button
                        key={skill.key}
                        disabled={!canOpen}
                        type="button"
                        role="listitem"
                        className="mw-skill-chip"
                        onClick={() => onOpenEnglish(skill.key)}
                      >
                        <span>{skill.label}</span>
                        <strong>{skill.count}</strong>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Block 3: Manual Daily Todo List */}
        <section className="mw-todo-section" aria-label="日常待办事项">
          <div className="mw-todo-section-head">
            <div className="mw-todo-section-title">
              <ListTodo size={15} className="mw-section-icon is-manual" aria-hidden="true" />
              <h2>待办事项</h2>
              <span className="mw-section-count">
                {manualTodos.length > 0 && remainingManualCount === 0
                  ? "已全部完成"
                  : `${remainingManualCount} 项未完成`}
              </span>
            </div>
          </div>

          <div className="mw-home-panel">
            {manualTodos.length === 0 ? (
              <div className="mw-home-empty">
                <p className="mw-muted">暂无普通待办，在上方输入框回车即可添加。</p>
              </div>
            ) : (
              <div className="mw-todo-list">
                {manualTodos.map((item) => (
                  <div
                    key={item.id}
                    className={`mw-todo-row mw-todo-row-manual ${item.done ? "is-done" : ""}`}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={item.done}
                      aria-label={`切换待办「${item.text}」状态`}
                      className={`mw-todo-check ${item.done ? "is-checked" : ""}`}
                      onClick={() => onToggleManualTodo(item.id)}
                    >
                      {item.done && <Check size={11} strokeWidth={2.8} aria-hidden="true" />}
                    </button>

                    <span className="mw-todo-text" onClick={() => onToggleManualTodo(item.id)}>
                      {item.text}
                    </span>

                    <button
                      type="button"
                      className="mw-todo-delete"
                      onClick={() => onDeleteManualTodo(item.id)}
                      aria-label={`删除待办「${item.text}」`}
                      title="删除"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
