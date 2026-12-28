export type EnglishSkillKey = "reading" | "listening" | "spelling" | "speaking";
export type EnglishAnySkill = EnglishSkillKey | "usage";
export type EnglishModeKey = EnglishSkillKey | "mixed";

export interface EnglishPhoneticPart {
  syllable: string;
  phonetic?: string;
}

export interface EnglishItem {
  id: string;
  text: string;
  meaning_zh: string;
  phonetic?: string | null;
  phonetic_parts?: EnglishPhoneticPart[] | null;
  example_sentence?: string | null;
  example_translation?: string | null;
  skills?: Partial<Record<EnglishAnySkill, number>>;
}

export interface EnglishPracticeTask {
  id: string;
  item_id: string;
  item_text?: string;
  word_card_item?: EnglishItem;
  skill: EnglishAnySkill;
  task_type:
    | "reading_choice"
    | "listening_choice"
    | "spelling_input"
    | "speaking_self_check"
    | "usage_self_check";
  prompt: string;
  correct_answer: string;
  item_meaning_zh?: string;
  example_sentence?: string | null;
  example_translation?: string | null;
  options?: string[];
  source_audio_url?: string | null;
  source_sentence?: string | null;
  source_translation?: string | null;
  source_start_ratio?: number | null;
  source_end_ratio?: number | null;
}

export interface EnglishTodayResponse {
  review_count: number;
  weak_skill: EnglishAnySkill | null;
  skill_counts: Partial<Record<EnglishAnySkill, number>>;
  new_item_count?: number;
  review_item_count?: number;
  overdue_review_count?: number;
  plan_progress?: {
    today_items?: { completed: number; total: number };
    today_prompts?: { completed: number; total: number };
  };
  tasks: EnglishPracticeTask[];
}

export interface EnglishPracticeResult {
  is_correct: boolean;
  self_rating?: string | null;
  feedback: string;
  correct_answer: string;
  score_change: number;
  skill: EnglishAnySkill;
  new_skill_score: number;
  linked_skill?: EnglishAnySkill | null;
  linked_score_change?: number;
  new_linked_skill_score?: number | null;
  item_status: string;
  retry_required: boolean;
  retry_task_id?: string | null;
}

export interface EnglishPronunciationAudio {
  audio_url: string;
  phonetic: string | null;
  accent?: string;
  speaker?: string | null;
  saved?: boolean;
}

export interface EnglishPronunciationLookup {
  provider: string;
  word: string;
  phonetics: EnglishPronunciationAudio[];
  saved?: boolean;
}

export const SKILL_LABELS: Record<EnglishAnySkill | "mixed", string> = {
  reading: "阅读",
  listening: "听力",
  spelling: "拼写",
  speaking: "口语",
  usage: "使用",
  mixed: "混合",
};

export function isCoreEnglishSkill(value: string | null | undefined): value is EnglishSkillKey {
  return (
    value === "reading" || value === "listening" || value === "spelling" || value === "speaking"
  );
}
