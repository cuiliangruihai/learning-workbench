import { QUESTION_TYPES, QUESTION_TYPE_LABELS } from "./grading";
import type { QuestionType } from "./types";

export const KIND_ORDER: QuestionType[] = QUESTION_TYPES;

export const KIND_LABELS: Record<QuestionType, string> = QUESTION_TYPE_LABELS;

export function formatDuration(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`;
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return "尚未练习";
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString("zh-CN");
}

export function formatDueTime(iso?: string): string {
  if (!iso) return "待开始";
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return "已到期";
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `${mins} 分钟后`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时后`;
  const days = Math.round(diff / 86_400_000);
  if (days < 30) return `${days} 天后`;
  return new Date(iso).toLocaleDateString("zh-CN");
}
