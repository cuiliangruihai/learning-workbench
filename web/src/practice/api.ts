import { serviceOrigin } from "@/contracts/serviceOrigin";
import { tabletApi } from "@/tablet";
import type { InkDocumentV1 } from "./ink";
import type {
  BootstrapPayload,
  CreateQuestionInput,
  DataSourceMode,
  FsrsRating,
  KnowledgeDoc,
  LearningRoadmap,
  MistakeReason,
  OtdStatus,
  Outcome,
  PracticeOcrResult,
  PracticeOverview,
  PracticeSearchResult,
  PracticeSettings,
  QuestionProgress,
  RoadmapInput,
  RoadmapStatus,
  SessionSummary,
  SubjectSummary,
} from "./types";

export function formatPracticeError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (/[\u4e00-\u9fff]/.test(msg) && !/^请求失败\s*\(\d+\)$/.test(msg)) {
      return msg.replace(/^请(?=[\u4e00-\u9fff])/, "");
    }
  }
  console.warn("[Practice]", err);
  return fallback;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${serviceOrigin}${url}`, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    console.warn(`[Practice] HTTP ${res.status} for ${url}`);
    throw Object.assign(new Error(data.error || "请求未成功，稍后重试。"), {
      status: res.status,
    });
  }
  return res.json() as Promise<T>;
}

function createSourceApi(source: DataSourceMode) {
  function withSource(pathname: string, query: Record<string, string> = {}): string {
    const params = new URLSearchParams({ ...query, source });
    return `${pathname}?${params}`;
  }

  return {
    overview(refresh = false): Promise<PracticeOverview> {
      const params = new URLSearchParams({ source, summary: "1" });
      if (refresh) params.set("refresh", "1");
      return request(`/api/practice/bootstrap?${params}`);
    },

    async bootstrap(
      refresh = false,
      previous?: BootstrapPayload | null,
    ): Promise<BootstrapPayload> {
      const path = "/api/practice/bootstrap";
      if (!refresh && previous?.source === source && previous.questionsVersion) {
        const update = await request<BootstrapPayload | Omit<BootstrapPayload, "questions">>(
          withSource(path, { knownQuestions: previous.questionsVersion }),
        );
        if ("questions" in update) return update;
        if (update.source === source && update.questionsVersion === previous.questionsVersion) {
          return { ...update, questions: previous.questions };
        }
        // An incomplete response with an unexpected version needs a full reload.
      }
      return request<BootstrapPayload>(withSource(path, refresh ? { refresh: "1" } : undefined));
    },

    recordAttempt(payload: {
      questionId: string;
      mode: "drill" | "fsrs";
      outcome: Outcome;
      userAnswer?: string;
      sketchDataUrl?: string;
      inkDocument?: InkDocumentV1;
      usedHint?: boolean;
      mistakeReasons?: MistakeReason[];
      note?: string;
      durationMs?: number;
      fsrsRating?: FsrsRating;
      skipAutoFsrs?: boolean;
    }): Promise<{ progress: QuestionProgress; subjects: SubjectSummary[] }> {
      return request(withSource("/api/practice/attempts"), {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },

    getInkDraft(questionId: string): Promise<{ document: InkDocumentV1 | null }> {
      return request(withSource("/api/practice/ink/draft", { questionId }));
    },

    saveInkDraft(
      questionId: string,
      document: InkDocumentV1 | null,
    ): Promise<{ ok: boolean; updatedAt?: string }> {
      return request(withSource("/api/practice/ink/draft"), {
        method: "PUT",
        body: JSON.stringify({ questionId, document }),
      });
    },

    getInkSnapshot(snapshotId: string): Promise<{ document: InkDocumentV1 | null }> {
      return request(withSource("/api/practice/ink/snapshot", { id: snapshotId }));
    },

    updateAttemptMeta(payload: {
      questionId: string;
      attemptId: string;
      mistakeReasons?: MistakeReason[];
      note?: string;
      outcome?: Outcome;
    }): Promise<{ progress: QuestionProgress; subjects: SubjectSummary[] }> {
      return request(withSource("/api/practice/attempts/meta"), {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    },

    saveDraft(payload: {
      questionId: string;
      draftText?: string;
      draftSketch?: string;
    }): Promise<{ progress: QuestionProgress }> {
      return request(withSource("/api/practice/drafts"), {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },

    toggleFsrs(
      questionId: string,
      enabled: boolean,
    ): Promise<{ progress: QuestionProgress; subjects: SubjectSummary[] }> {
      return request(withSource("/api/practice/fsrs/toggle"), {
        method: "POST",
        body: JSON.stringify({ questionId, enabled }),
      });
    },

    toggleStar(questionId: string, starred: boolean): Promise<{ progress: QuestionProgress }> {
      return request(withSource("/api/practice/star"), {
        method: "POST",
        body: JSON.stringify({ questionId, starred }),
      });
    },

    resolveMistake(
      questionId: string,
      resolved: boolean,
    ): Promise<{ progress: QuestionProgress; subjects: SubjectSummary[] }> {
      return request(withSource("/api/practice/mistakes/resolve"), {
        method: "POST",
        body: JSON.stringify({ questionId, resolved }),
      });
    },

    recordSession(
      summary: Omit<SessionSummary, "id" | "timestamp">,
    ): Promise<{ session: SessionSummary }> {
      return request(withSource("/api/practice/sessions"), {
        method: "POST",
        body: JSON.stringify(summary),
      });
    },

    updateSettings(patch: Partial<PracticeSettings>): Promise<{ settings: PracticeSettings }> {
      return request(withSource("/api/practice/settings"), {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    },

    listRoadmaps(): Promise<{ source: DataSourceMode; roadmaps: LearningRoadmap[] }> {
      return request(withSource("/api/practice/roadmaps"));
    },

    saveRoadmap(
      input: RoadmapInput,
    ): Promise<{ roadmap: LearningRoadmap; roadmaps: LearningRoadmap[] }> {
      return request(withSource("/api/practice/roadmaps"), {
        method: "PUT",
        body: JSON.stringify(input),
      });
    },

    updateMilestone(payload: {
      roadmapId: string;
      milestoneId: string;
      status?: RoadmapStatus;
      material?: string;
      note?: string;
    }): Promise<{ roadmap: LearningRoadmap; roadmaps: LearningRoadmap[] }> {
      return request(withSource("/api/practice/roadmaps/milestone"), {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    },

    deleteRoadmap(id: string): Promise<{ ok: boolean; roadmaps: LearningRoadmap[] }> {
      return request(withSource("/api/practice/roadmaps", { id }), {
        method: "DELETE",
      });
    },

    searchQuestions(params: {
      q?: string;
      subject?: string;
      scope?: "all" | "mistakes" | "unattempted" | "due" | "starred";
      limit?: number;
      offset?: number;
    }): Promise<PracticeSearchResult> {
      const query: Record<string, string> = {};
      if (params.q) query.q = params.q;
      if (params.subject) query.subject = params.subject;
      if (params.scope) query.scope = params.scope;
      if (typeof params.limit === "number") query.limit = String(params.limit);
      if (typeof params.offset === "number") query.offset = String(params.offset);
      return request(withSource("/api/practice/questions/search", query));
    },
  };
}

export const practiceApi = {
  mock: createSourceApi("mock"),
  vault: createSourceApi("vault"),

  resetMock(): Promise<BootstrapPayload> {
    return request<BootstrapPayload>("/api/practice/mock/reset", {
      method: "POST",
      body: "{}",
    });
  },

  createQuestion(input: CreateQuestionInput): Promise<{
    sourcePath: string;
    questionsVersion?: string;
    questions: BootstrapPayload["questions"];
    subjects: SubjectSummary[];
    state: BootstrapPayload["state"];
  }> {
    return request("/api/practice/questions", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  deleteDeck(sourcePath: string): Promise<{
    sourcePath: string;
    trashedPath: string;
    questionsVersion?: string;
    questions: BootstrapPayload["questions"];
    subjects: SubjectSummary[];
    state: BootstrapPayload["state"];
  }> {
    const params = new URLSearchParams({ source: "vault", sourcePath });
    return request(`/api/practice/deck?${params.toString()}`, {
      method: "DELETE",
    });
  },

  getKnowledge(title: string): Promise<KnowledgeDoc> {
    return request(`/api/practice/knowledge?title=${encodeURIComponent(title)}`);
  },

  recognizeHandwriting(
    pngBase64: string,
    mode: "math" | "multilingual" | "english" = "math",
  ): Promise<PracticeOcrResult> {
    return request("/api/practice/ocr", {
      method: "POST",
      body: JSON.stringify({ pngBase64, mode }),
    });
  },

  getOtdStatus(refresh = false): Promise<OtdStatus> {
    return tabletApi.getStatus(refresh);
  },

  lockOtdArea(payload: {
    left: number;
    top: number;
    width: number;
    height: number;
    clientId: string;
    tabletRotation?: 0 | 90 | 270;
    lockAspectRatio?: boolean;
  }): Promise<OtdStatus> {
    return tabletApi.lockArea(payload);
  },

  heartbeatOtd(clientId: string): Promise<OtdStatus> {
    return tabletApi.heartbeat(clientId);
  },

  restoreOtd(
    payload: { clientId?: string; force?: boolean } = {},
    keepalive = false,
  ): Promise<OtdStatus> {
    return tabletApi.restore(payload, keepalive);
  },

  restartOtd(): Promise<OtdStatus> {
    return tabletApi.restart();
  },
};
