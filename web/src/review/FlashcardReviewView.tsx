import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Flame,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Undo2,
  Volume2,
  X,
} from "lucide-react";
import { classifyErrorKind, smallCountBucket, trackEvent, trackException } from "@/analytics";
import type { WorkbenchBackend } from "@/contracts/ipc";
import type {
  DeckSummary,
  FlashcardRatingMode,
  Fsrs7ScheduleSnapshot,
  LearningAttemptRecord,
  ParsedFlashcard,
  ReviewRating,
  ReviewSessionSettings,
} from "@/contracts/types";
import { fitDisplayMath, renderMarkdownToHtml } from "@/editor/markdownSyntax";
import { ReviewScratchpad } from "./ReviewScratchpad";
import "./review.css";

export interface FlashcardReviewViewProps {
  backend: WorkbenchBackend;
  initialDeckPath?: string | null;
  compactMode?: boolean;
  isDemoMode?: boolean;
  onOpenSourceNote?: (path: string, line?: number) => void;
  onStuckRecorded?: (attempt: LearningAttemptRecord) => void;
  onClose?: () => void;
}

const DEFAULT_SETTINGS: ReviewSessionSettings = {
  ratingMode: "again-good",
  showIntervals: false,
  autoPlayAudio: true,
  desiredRetention: 0.9,
  maximumInterval: 36525,
};

const MAX_FLIP_SAMPLE_MS = 5 * 60 * 1000;

interface ReviewSessionMetrics {
  startedAt: number;
  cram: boolean;
  cardsRated: number;
  againCount: number;
  undoCount: number;
  stuckCount: number;
  deckSwitchedCount: number;
  flipTotalMs: number;
  flipSamples: number;
  newRated: number;
  dueRated: number;
  learningRated: number;
  basicRated: number;
  reversedRated: number;
  clozeRated: number;
  completedReported: boolean;
}

function recordRatedCardMetrics(
  session: ReviewSessionMetrics | null,
  card: ParsedFlashcard,
  rating: ReviewRating,
): void {
  if (!session) return;
  session.cardsRated += 1;
  if (rating === 1) {
    session.againCount += 1;
  }
  switch (card.status) {
    case "new":
      session.newRated += 1;
      break;
    case "due":
      session.dueRated += 1;
      break;
    case "learning":
      session.learningRated += 1;
      break;
    case "scheduled":
      break;
  }
  switch (card.cardType) {
    case "single":
    case "multi":
      session.basicRated += 1;
      break;
    case "single-reversed":
    case "multi-reversed":
      session.reversedRated += 1;
      break;
    case "cloze":
      session.clozeRated += 1;
      break;
  }
}

interface UndoHistoryItem {
  card: ParsedFlashcard;
  previousQueue: ParsedFlashcard[];
  previousCompletedCount: number;
  wasCram: boolean;
}

interface RatingOption {
  rating: ReviewRating;
  label: string;
  englishName: string;
  shortcut: string;
  tone: "again" | "hard" | "good" | "easy";
  ariaLabel: string;
}

/**
 * Normalizes either a pre-nested DeckSummary tree (from Rust mw-learn) or a flat
 * deck list (e.g., from MemoryBackendAdapter) into a clean nested deck tree.
 */
export function normalizeDeckTree(decks: DeckSummary[]): DeckSummary[] {
  if (decks.length === 0) return [];

  const hasNestedChildren = decks.some((d) => d.children && d.children.length > 0);
  if (hasNestedChildren) {
    const normalizeDepths = (nodes: DeckSummary[], depth: number): DeckSummary[] =>
      nodes.map((node) => ({
        ...node,
        depth,
        children: normalizeDepths(node.children ?? [], depth + 1),
      }));
    return normalizeDepths(decks, 0);
  }

  // Flat deck list: build nested tree from slash-separated paths
  interface MutableNode {
    path: string;
    name: string;
    dueCount: number;
    newCount: number;
    learningCount: number;
    totalCount: number;
    isExplicit: boolean;
    children: Map<string, MutableNode>;
  }

  const hasExplicitRoot = decks.some((d) => d.path === "#flashcards");
  const allUnderFlashcards = decks.every(
    (d) => d.path === "#flashcards" || d.path.startsWith("#flashcards/"),
  );
  const stripRootPrefix = allUnderFlashcards && !hasExplicitRoot;

  const roots = new Map<string, MutableNode>();

  for (const deck of decks) {
    const rawSegments = deck.path.split("/").filter(Boolean);
    const segments =
      stripRootPrefix && rawSegments[0] === "#flashcards" ? rawSegments.slice(1) : rawSegments;

    if (segments.length === 0) continue;

    let currentMap = roots;
    let builtPath = stripRootPrefix ? "#flashcards" : "";

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      builtPath = builtPath ? `${builtPath}/${seg}` : seg;
      let node = currentMap.get(seg);
      if (!node) {
        node = {
          path: builtPath,
          name: seg,
          dueCount: 0,
          newCount: 0,
          learningCount: 0,
          totalCount: 0,
          isExplicit: false,
          children: new Map(),
        };
        currentMap.set(seg, node);
      }

      if (i === segments.length - 1) {
        node.path = deck.path;
        node.name = deck.name || seg;
        node.dueCount += deck.dueCount;
        node.newCount += deck.newCount;
        node.learningCount += deck.learningCount;
        node.totalCount += deck.totalCount;
        node.isExplicit = true;
      }

      currentMap = node.children;
    }
  }

  const finalize = (map: Map<string, MutableNode>, depth: number): DeckSummary[] => {
    const out: DeckSummary[] = [];
    for (const node of map.values()) {
      const children = finalize(node.children, depth + 1);
      let dueCount = node.dueCount;
      let newCount = node.newCount;
      let learningCount = node.learningCount;
      let totalCount = node.totalCount;
      if (!node.isExplicit && children.length > 0) {
        dueCount = children.reduce((sum, c) => sum + c.dueCount, 0);
        newCount = children.reduce((sum, c) => sum + c.newCount, 0);
        learningCount = children.reduce((sum, c) => sum + c.learningCount, 0);
        totalCount = children.reduce((sum, c) => sum + c.totalCount, 0);
      } else if (node.isExplicit && children.length > 0) {
        dueCount += children.reduce((sum, c) => sum + c.dueCount, 0);
        newCount += children.reduce((sum, c) => sum + c.newCount, 0);
        learningCount += children.reduce((sum, c) => sum + c.learningCount, 0);
        totalCount += children.reduce((sum, c) => sum + c.totalCount, 0);
      }
      out.push({
        path: node.path,
        name: node.name,
        depth,
        dueCount,
        newCount,
        learningCount,
        totalCount,
        children,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  };

  return finalize(roots, 0);
}

function formatDaysInterval(days: number): string {
  if (days < 1 / 24) {
    const mins = Math.max(1, Math.round(days * 1440));
    return `${mins} 分钟`;
  }
  if (days < 1) {
    const hours = Math.max(1, Math.round(days * 24));
    return `${hours} 小时`;
  }
  if (days < 30) {
    return `${Math.max(1, Math.round(days))} 天`;
  }
  if (days < 365) {
    return `${(days / 30).toFixed(1)} 月`;
  }
  return `${(days / 365).toFixed(1)} 年`;
}

function estimateIntervalLabel(card: ParsedFlashcard, rating: ReviewRating): string {
  const s = card.schedule?.stability;
  if (!s || s <= 0) {
    if (rating === 1) return "1 分钟";
    if (rating === 2) return "1 天";
    if (rating === 3) return "4 天";
    return "11 天";
  }
  if (rating === 1) return "1 分钟";
  if (rating === 2) return formatDaysInterval(Math.max(0.5, s * 0.8));
  if (rating === 3) return formatDaysInterval(Math.max(1, s * 2.1));
  return formatDaysInterval(Math.max(2, s * 3.4));
}

function getRatingOptions(mode: FlashcardRatingMode): RatingOption[] {
  if (mode === "hard-easy") {
    return [
      {
        rating: 2,
        label: "较难",
        englishName: "Hard",
        shortcut: "1",
        tone: "hard",
        ariaLabel: "Hard (1)",
      },
      {
        rating: 4,
        label: "简单",
        englishName: "Easy",
        shortcut: "2",
        tone: "easy",
        ariaLabel: "Easy (2)",
      },
    ];
  }
  if (mode === "four-button") {
    return [
      {
        rating: 1,
        label: "答错",
        englishName: "Again",
        shortcut: "1",
        tone: "again",
        ariaLabel: "Again (1)",
      },
      {
        rating: 2,
        label: "较难",
        englishName: "Hard",
        shortcut: "2",
        tone: "hard",
        ariaLabel: "Hard (2)",
      },
      {
        rating: 3,
        label: "记得",
        englishName: "Good",
        shortcut: "3",
        tone: "good",
        ariaLabel: "Good (3)",
      },
      {
        rating: 4,
        label: "简单",
        englishName: "Easy",
        shortcut: "4",
        tone: "easy",
        ariaLabel: "Easy (4)",
      },
    ];
  }
  return [
    {
      rating: 1,
      label: "答错",
      englishName: "Again",
      shortcut: "1",
      tone: "again",
      ariaLabel: "Again (1)",
    },
    {
      rating: 3,
      label: "记得",
      englishName: "Good",
      shortcut: "2",
      tone: "good",
      ariaLabel: "Good (2)",
    },
  ];
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function cardTypeBadge(cardType: ParsedFlashcard["cardType"]): string | null {
  switch (cardType) {
    case "single-reversed":
    case "multi-reversed":
      return "双向卡";
    case "cloze":
      return "填空卡";
    default:
      return null;
  }
}

function statusBadgeLabel(status: ParsedFlashcard["status"]): string {
  switch (status) {
    case "new":
      return "新卡";
    case "due":
      return "待复习";
    case "learning":
      return "学习中";
    case "scheduled":
      return "已排期";
  }
}

function extractFilename(embedPath: string): string {
  const clean = embedPath.split("|")[0].trim();
  return clean.split("/").pop() ?? clean;
}

export const FlashcardReviewView: React.FC<FlashcardReviewViewProps> = ({
  backend,
  initialDeckPath = null,
  compactMode = false,
  isDemoMode = false,
  onOpenSourceNote,
  onStuckRecorded,
  onClose,
}) => {
  const [rawDecks, setRawDecks] = useState<DeckSummary[]>([]);
  const [decksLoading, setDecksLoading] = useState<boolean>(true);
  const [collapsedDecks, setCollapsedDecks] = useState<Set<string>>(() => new Set());
  const [selectedDeckPath, setSelectedDeckPath] = useState<string | null>(initialDeckPath ?? null);
  const [cram, setCram] = useState<boolean>(false);

  const [settings, setSettings] = useState<ReviewSessionSettings>(DEFAULT_SETTINGS);
  const settingsInitializedRef = useRef<boolean>(false);

  const [queue, setQueue] = useState<ParsedFlashcard[]>([]);
  const [queueLoading, setQueueLoading] = useState<boolean>(true);
  const [completedCount, setCompletedCount] = useState<number>(0);
  const [againCount, setAgainCount] = useState<number>(0);
  const [flipped, setFlipped] = useState<boolean>(false);
  const [isRating, setIsRating] = useState<boolean>(false);
  const [undoStack, setUndoStack] = useState<UndoHistoryItem[]>([]);

  const [notice, setNotice] = useState<{ text: string; tone?: "info" | "error" } | null>(null);
  const [isNarrow, setIsNarrow] = useState<boolean>(false);
  const isCompactLayout = compactMode || isNarrow;
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => !compactMode);
  const [scratchOpen, setScratchOpen] = useState<boolean>(() => !compactMode);
  const [scratchDraft, setScratchDraft] = useState<string>("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const prevCompactRef = useRef<boolean>(compactMode);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateWidth = (width: number) => {
      if (width <= 0) return;
      setIsNarrow(width <= 860);
    };
    updateWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (prevCompactRef.current === isCompactLayout) return;
    prevCompactRef.current = isCompactLayout;
    if (isCompactLayout) {
      setSidebarOpen(false);
      setScratchOpen(false);
    } else {
      setSidebarOpen(true);
      setScratchOpen(true);
    }
  }, [isCompactLayout]);

  // Inline stuck / next-day independent retry drawer state
  const [stuckDrawerOpen, setStuckDrawerOpen] = useState<boolean>(false);
  const [stuckPrompt, setStuckPrompt] = useState<string>("");
  const [stuckStep, setStuckStep] = useState<string>("");
  const [stuckAttemptText, setStuckAttemptText] = useState<string>("");
  const [stuckSaving, setStuckSaving] = useState<boolean>(false);
  const [recordedStuckCardIds, setRecordedStuckCardIds] = useState<Set<string>>(() => new Set());

  // Asset resolution & audio playback
  const [resolvedAssets, setResolvedAssets] = useState<Record<string, string>>({});
  const [playingAudioKey, setPlayingAudioKey] = useState<string | null>(null);
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const lastAutoPlayedRef = useRef<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const frontBodyRef = useRef<HTMLDivElement | null>(null);
  const backBodyRef = useRef<HTMLDivElement | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueReqSeqRef = useRef<number>(0);
  const isRatingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const reviewSessionRef = useRef<ReviewSessionMetrics | null>(null);
  const cardShownAtRef = useRef<number | null>(null);
  const cardFlipRecordedRef = useRef<boolean>(false);
  const prevSelectedDeckPathRef = useRef<string | null>(initialDeckPath ?? null);

  const flushReviewSession = useCallback((reason: "completed" | "closed" | "deck_switched") => {
    const session = reviewSessionRef.current;
    if (!session || session.completedReported) return;
    session.completedReported = true;
    reviewSessionRef.current = null;
    const avgFlipMs =
      session.flipSamples > 0 ? Math.round(session.flipTotalMs / session.flipSamples) : null;
    trackEvent("review_session_ended", {
      reason,
      cards_rated: session.cardsRated,
      again_count: session.againCount,
      undo_count: session.undoCount,
      stuck_count: session.stuckCount,
      deck_switched_count: session.deckSwitchedCount,
      avg_flip_ms: avgFlipMs,
      new_rated: session.newRated,
      due_rated: session.dueRated,
      learning_rated: session.learningRated,
      basic_rated: session.basicRated,
      reversed_rated: session.reversedRated,
      cloze_rated: session.clozeRated,
      cram: session.cram,
      duration_ms: Math.max(0, Math.round(performance.now() - session.startedAt)),
      completed: reason === "completed",
    });
  }, []);

  const deckTree = useMemo(() => normalizeDeckTree(rawDecks), [rawDecks]);

  const rootCounts = useMemo(() => {
    let dueCount = 0;
    let learningCount = 0;
    let newCount = 0;
    let totalCount = 0;
    for (const d of deckTree) {
      dueCount += d.dueCount;
      learningCount += d.learningCount;
      newCount += d.newCount;
      totalCount += d.totalCount;
    }
    return { dueCount, learningCount, newCount, totalCount };
  }, [deckTree]);

  const activeCard = queue[0] ?? null;

  const showNotice = useCallback((text: string, tone: "info" | "error" = "info") => {
    if (noticeTimerRef.current !== null) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice({ text, tone });
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      if (mountedRef.current) setNotice(null);
    }, 3200);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushReviewSession("closed");
      if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    };
  }, [flushReviewSession]);

  const loadDecks = useCallback(async () => {
    if (!backend.listReviewDecks) {
      setDecksLoading(false);
      return;
    }
    try {
      const list = await backend.listReviewDecks();
      if (!mountedRef.current) return;
      setRawDecks(list);
    } catch (err) {
      if (mountedRef.current) {
        showNotice(`加载卡组失败：${err instanceof Error ? err.message : String(err)}`, "error");
      }
    } finally {
      if (mountedRef.current) setDecksLoading(false);
    }
  }, [backend, showNotice]);

  const loadQueue = useCallback(
    async (deckPath: string | null, cramMode: boolean) => {
      if (!backend.getReviewQueue) {
        setQueue([]);
        setQueueLoading(false);
        return;
      }
      flushReviewSession("closed");
      const reqId = ++queueReqSeqRef.current;
      setQueueLoading(true);
      try {
        const res = await backend.getReviewQueue(deckPath, cramMode);
        if (!mountedRef.current || reqId !== queueReqSeqRef.current) return;
        setQueue(res.cards);
        setCompletedCount(0);
        setAgainCount(0);
        setFlipped(false);
        setStuckDrawerOpen(false);
        setUndoStack([]);
        lastAutoPlayedRef.current = null;
        if (!settingsInitializedRef.current && res.settings) {
          settingsInitializedRef.current = true;
          setSettings(res.settings);
        }
        flushReviewSession("closed");
        if (res.cards.length > 0) {
          const startedAt = performance.now();
          cardShownAtRef.current = startedAt;
          cardFlipRecordedRef.current = false;
          reviewSessionRef.current = {
            startedAt,
            cram: cramMode,
            cardsRated: 0,
            againCount: 0,
            undoCount: 0,
            stuckCount: 0,
            deckSwitchedCount: 0,
            flipTotalMs: 0,
            flipSamples: 0,
            newRated: 0,
            dueRated: 0,
            learningRated: 0,
            basicRated: 0,
            reversedRated: 0,
            clozeRated: 0,
            completedReported: false,
          };
          trackEvent("review_session_started", {
            has_deck_filter: Boolean(deckPath),
            cram: cramMode,
            queue_size: res.cards.length,
            queue_size_bucket: smallCountBucket(res.cards.length),
            is_demo_mode: isDemoMode,
          });
        } else {
          cardShownAtRef.current = null;
          cardFlipRecordedRef.current = false;
        }
      } catch (err) {
        if (!mountedRef.current || reqId !== queueReqSeqRef.current) return;
        setQueue([]);
        cardShownAtRef.current = null;
        cardFlipRecordedRef.current = false;
        showNotice(
          `加载复习队列失败：${err instanceof Error ? err.message : String(err)}`,
          "error",
        );
      } finally {
        if (mountedRef.current && reqId === queueReqSeqRef.current) {
          setQueueLoading(false);
        }
      }
    },
    [backend, flushReviewSession, isDemoMode, showNotice],
  );

  // Sync initialDeckPath if parent changes it
  useEffect(() => {
    setSelectedDeckPath(initialDeckPath ?? null);
  }, [initialDeckPath]);

  // Initial deck load + subscription to backend review state updates
  useEffect(() => {
    void loadDecks();
    const unsub = backend.onReviewStateChange?.(() => {
      void loadDecks();
    });
    return () => {
      unsub?.();
    };
  }, [backend, loadDecks]);

  // Load queue whenever deck or cram mode changes
  useEffect(() => {
    const deckChanged = prevSelectedDeckPathRef.current !== selectedDeckPath;
    prevSelectedDeckPathRef.current = selectedDeckPath;
    if (deckChanged && reviewSessionRef.current) {
      reviewSessionRef.current.deckSwitchedCount += 1;
      flushReviewSession("deck_switched");
    }
    void loadQueue(selectedDeckPath, cram);
  }, [flushReviewSession, loadQueue, selectedDeckPath, cram]);

  const activeCardId = activeCard?.id ?? null;

  // Close stuck drawer whenever active card changes
  useEffect(() => {
    setStuckDrawerOpen(false);
    setPlayingAudioKey(null);
  }, [activeCardId]);

  // Reset flip hesitation timer when a new card is shown or flipped resets
  useEffect(() => {
    if (activeCardId && !flipped) {
      cardShownAtRef.current = performance.now();
      cardFlipRecordedRef.current = false;
    } else if (!activeCardId) {
      cardShownAtRef.current = null;
      cardFlipRecordedRef.current = false;
    }
  }, [activeCardId, flipped]);

  // Markdown rendering for front and back
  const syncResolveAsset = useCallback(
    (relPath: string) => {
      if (!activeCard) return relPath;
      return resolvedAssets[`${activeCard.notePath}::${relPath}`] ?? relPath;
    },
    [activeCard, resolvedAssets],
  );

  const frontRendered = useMemo(() => {
    if (!activeCard) return null;
    return renderMarkdownToHtml(activeCard.front, {
      notePath: activeCard.notePath,
      resolveAssetUrl: syncResolveAsset,
    });
  }, [activeCard, syncResolveAsset]);

  const backRendered = useMemo(() => {
    if (!activeCard) return null;
    return renderMarkdownToHtml(activeCard.back, {
      notePath: activeCard.notePath,
      resolveAssetUrl: syncResolveAsset,
    });
  }, [activeCard, syncResolveAsset]);

  const frontAudioEmbeds = useMemo(() => {
    if (!activeCard || activeCard.audioEmbeds.length === 0) return [];
    return activeCard.audioEmbeds.filter((embed) => activeCard.front.includes(embed));
  }, [activeCard]);

  const backAudioEmbeds = useMemo(() => {
    if (!activeCard || activeCard.audioEmbeds.length === 0) return [];
    return activeCard.audioEmbeds.filter((embed) => !activeCard.front.includes(embed));
  }, [activeCard]);

  // Resolve embedded image/SVG/audio asset URLs asynchronously via backend
  useEffect(() => {
    if (!activeCard) return;
    const allAssets = new Set<string>([
      ...activeCard.audioEmbeds,
      ...(frontRendered?.assets ?? []),
      ...(backRendered?.assets ?? []),
    ]);
    const pending = [...allAssets].filter(
      (rel) => !resolvedAssets[`${activeCard.notePath}::${rel}`],
    );
    if (pending.length === 0) return;

    let cancelled = false;
    Promise.all(
      pending.map(async (rel) => {
        try {
          const url = await backend.resolveAssetUrl(rel, activeCard.notePath);
          return [`${activeCard.notePath}::${rel}`, url] as const;
        } catch {
          return [`${activeCard.notePath}::${rel}`, rel] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled || !mountedRef.current) return;
      setResolvedAssets((prev) => {
        const next = { ...prev };
        for (const [k, v] of pairs) {
          if (v) next[k] = v;
        }
        return next;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeCard, backend, frontRendered, backRendered, resolvedAssets]);

  // Auto-fit KaTeX display math inside rendered faces
  useEffect(() => {
    fitDisplayMath(frontBodyRef.current);
  }, [frontRendered?.html]);

  useEffect(() => {
    if (flipped) {
      fitDisplayMath(backBodyRef.current);
    }
  }, [flipped, backRendered?.html]);

  const playAudioEmbed = useCallback(
    (embed: string) => {
      if (!activeCard) return;
      const key = `${activeCard.notePath}::${embed}`;
      const el = audioElsRef.current.get(key);
      if (!el) return;
      try {
        el.currentTime = 0;
        const result = el.play();
        if (result && typeof result.catch === "function") {
          result.catch(() => {
            if (mountedRef.current) setPlayingAudioKey(null);
          });
        }
      } catch {
        if (mountedRef.current) setPlayingAudioKey(null);
      }
    },
    [activeCard],
  );

  // Auto-play audio when enabled (front audio on card display; back audio on answer reveal)
  useEffect(() => {
    if (!activeCard || !settings.autoPlayAudio) return;

    if (!flipped && frontAudioEmbeds.length > 0) {
      const target = frontAudioEmbeds[0];
      const key = `${activeCard.notePath}::${target}`;
      const playSignature = `${activeCard.id}::front::${target}`;
      if (
        Object.prototype.hasOwnProperty.call(resolvedAssets, key) &&
        lastAutoPlayedRef.current !== playSignature
      ) {
        lastAutoPlayedRef.current = playSignature;
        playAudioEmbed(target);
      }
      return;
    }

    if (flipped && backAudioEmbeds.length > 0) {
      const target = backAudioEmbeds[0];
      const key = `${activeCard.notePath}::${target}`;
      const playSignature = `${activeCard.id}::back::${target}`;
      if (
        Object.prototype.hasOwnProperty.call(resolvedAssets, key) &&
        lastAutoPlayedRef.current !== playSignature
      ) {
        lastAutoPlayedRef.current = playSignature;
        playAudioEmbed(target);
      }
    }
  }, [
    activeCard,
    flipped,
    frontAudioEmbeds,
    backAudioEmbeds,
    playAudioEmbed,
    resolvedAssets,
    settings.autoPlayAudio,
  ]);

  const updateSetting = useCallback(
    (patch: Partial<ReviewSessionSettings>) => {
      settingsInitializedRef.current = true;
      setSettings((prev) => ({ ...prev, ...patch }));
      void backend.updateReviewSettings?.(patch).catch(() => {});
    },
    [backend],
  );

  const handleToggleDeckCollapse = useCallback((deckPath: string) => {
    setCollapsedDecks((prev) => {
      const next = new Set(prev);
      if (next.has(deckPath)) next.delete(deckPath);
      else next.add(deckPath);
      return next;
    });
  }, []);

  const handleSelectDeck = useCallback(
    (deckPath: string | null) => {
      setSelectedDeckPath(deckPath);
      if (isCompactLayout) {
        setSidebarOpen(false);
      }
      stageRef.current?.focus({ preventScroll: true });
    },
    [isCompactLayout],
  );

  const handleReveal = useCallback(() => {
    if (!activeCard || flipped) return;
    if (
      reviewSessionRef.current &&
      cardShownAtRef.current !== null &&
      !cardFlipRecordedRef.current
    ) {
      const elapsed = performance.now() - cardShownAtRef.current;
      if (elapsed >= 0 && elapsed <= MAX_FLIP_SAMPLE_MS) {
        reviewSessionRef.current.flipTotalMs += elapsed;
        reviewSessionRef.current.flipSamples += 1;
      }
      cardFlipRecordedRef.current = true;
    }
    setFlipped(true);
  }, [activeCard, flipped]);

  const handleRate = useCallback(
    async (rating: ReviewRating) => {
      if (!activeCard || !flipped || isRatingRef.current) return;

      const snapshotQueue = queue;
      const snapshotCompleted = completedCount;
      const rest = queue.slice(1);

      // Cram mode: never mutates FSRS schedule
      if (cram) {
        setUndoStack((prev) => [
          ...prev,
          {
            card: activeCard,
            previousQueue: snapshotQueue,
            previousCompletedCount: snapshotCompleted,
            wasCram: true,
          },
        ]);
        if (rating === 1) {
          const insertAt = Math.min(rest.length, 3);
          const nextQueue = [...rest.slice(0, insertAt), activeCard, ...rest.slice(insertAt)];
          recordRatedCardMetrics(reviewSessionRef.current, activeCard, rating);
          setQueue(nextQueue);
          setAgainCount((c) => c + 1);
          setFlipped(false);
          setStuckDrawerOpen(false);
          lastAutoPlayedRef.current = null;
          showNotice("突击模式：已重新排入本轮复习队列");
        } else {
          recordRatedCardMetrics(reviewSessionRef.current, activeCard, rating);
          setQueue(rest);
          setCompletedCount((c) => c + 1);
          setFlipped(false);
          setStuckDrawerOpen(false);
          lastAutoPlayedRef.current = null;
          if (rest.length === 0) flushReviewSession("completed");
        }
        return;
      }

      if (!backend.rateFlashcard) return;
      isRatingRef.current = true;
      setIsRating(true);
      try {
        const result = await backend.rateFlashcard({
          notePath: activeCard.notePath,
          cardId: activeCard.id,
          blockId: activeCard.blockId,
          cardIndexInQuestion: activeCard.cardIndexInQuestion,
          startLine: activeCard.startLine,
          endLine: activeCard.endLine,
          rating,
          cram: false,
        });
        if (!mountedRef.current) return;

        setUndoStack((prev) => [
          ...prev,
          {
            card: activeCard,
            previousQueue: snapshotQueue,
            previousCompletedCount: snapshotCompleted,
            wasCram: false,
          },
        ]);

        const updatedCard: ParsedFlashcard = {
          ...activeCard,
          blockId: result.blockId,
          schedule: result.schedule,
          status: rating === 1 && result.schedule.scheduledDays < 0.02 ? "learning" : "scheduled",
        };

        if (rating === 1 && result.schedule.scheduledDays < 0.02) {
          const insertAt = Math.min(rest.length, 3);
          const nextQueue = [...rest.slice(0, insertAt), updatedCard, ...rest.slice(insertAt)];
          recordRatedCardMetrics(reviewSessionRef.current, activeCard, rating);
          setQueue(nextQueue);
          setAgainCount((c) => c + 1);
          setFlipped(false);
          setStuckDrawerOpen(false);
          lastAutoPlayedRef.current = null;
          showNotice(
            settings.showIntervals && result.nextIntervalLabel
              ? `已重新排入本轮学习队列（${result.nextIntervalLabel}）`
              : "已重新排入本轮学习队列",
          );
        } else {
          recordRatedCardMetrics(reviewSessionRef.current, activeCard, rating);
          setQueue(rest);
          setCompletedCount((c) => c + 1);
          setFlipped(false);
          setStuckDrawerOpen(false);
          lastAutoPlayedRef.current = null;
          if (rest.length === 0) flushReviewSession("completed");
          if (settings.showIntervals && result.nextIntervalLabel) {
            showNotice(`已评分 · 下次复习：${result.nextIntervalLabel}`);
          }
        }

        void loadDecks();
      } catch (err) {
        trackEvent("review_rate_failed", { error_kind: classifyErrorKind(err) });
        trackException(err, { area: "review_rate" });
        if (mountedRef.current) {
          showNotice(`评分失败：${err instanceof Error ? err.message : String(err)}`, "error");
        }
      } finally {
        isRatingRef.current = false;
        if (mountedRef.current) setIsRating(false);
      }
    },
    [
      activeCard,
      backend,
      completedCount,
      cram,
      flipped,
      flushReviewSession,
      loadDecks,
      queue,
      settings.showIntervals,
      showNotice,
    ],
  );

  const handleUndo = useCallback(async () => {
    if (undoStack.length === 0 || isRatingRef.current) return;
    const last = undoStack[undoStack.length - 1];

    let restoredSchedule: Fsrs7ScheduleSnapshot | null | undefined;
    if (!last.wasCram && backend.undoLastRating) {
      try {
        restoredSchedule = await backend.undoLastRating();
      } catch (err) {
        if (mountedRef.current) {
          showNotice(`撤销评分失败：${err instanceof Error ? err.message : String(err)}`, "error");
        }
        return;
      }
    }

    if (!mountedRef.current) return;

    const restoredQueue = last.previousQueue.map((item, idx) =>
      idx === 0 && restoredSchedule !== undefined
        ? { ...item, schedule: restoredSchedule ?? item.schedule }
        : item,
    );

    if (reviewSessionRef.current) {
      reviewSessionRef.current.undoCount += 1;
    }
    setUndoStack((prev) => prev.slice(0, -1));
    setQueue(restoredQueue);
    setCompletedCount(last.previousCompletedCount);
    setFlipped(false);
    lastAutoPlayedRef.current = null;
    showNotice("已撤销上一次评分");

    if (!last.wasCram) {
      void loadDecks();
    }
  }, [backend, loadDecks, showNotice, undoStack]);

  const handleOpenStuckDrawer = useCallback(() => {
    if (!activeCard) return;
    setStuckPrompt(activeCard.front);
    setStuckStep("");
    setStuckAttemptText(scratchDraft);
    setStuckDrawerOpen(true);
  }, [activeCard, scratchDraft]);

  const handleSubmitStuck = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!activeCard || !backend.createLearningAttempt || stuckSaving) return;

      setStuckSaving(true);
      try {
        const record = await backend.createLearningAttempt({
          sourcePath: activeCard.notePath,
          cardId: activeCard.id,
          knowledgePaths: activeCard.knowledgeLinks,
          problemPrompt: stuckPrompt.trim() || activeCard.front,
          stuckStep: stuckStep.trim() ? stuckStep.trim() : null,
          sourceLine: activeCard.startLine,
          originalAttempt: stuckAttemptText,
        });
        if (!mountedRef.current) return;
        if (reviewSessionRef.current) {
          reviewSessionRef.current.stuckCount += 1;
        }
        setRecordedStuckCardIds((prev) => {
          const next = new Set(prev);
          next.add(activeCard.id);
          return next;
        });
        setStuckDrawerOpen(false);
        showNotice("已记为卡住，安排明日独立重试");
        onStuckRecorded?.(record);
      } catch (err) {
        if (mountedRef.current) {
          showNotice(`记录失败：${err instanceof Error ? err.message : String(err)}`, "error");
        }
      } finally {
        if (mountedRef.current) setStuckSaving(false);
      }
    },
    [
      activeCard,
      backend,
      onStuckRecorded,
      showNotice,
      stuckAttemptText,
      stuckPrompt,
      stuckSaving,
      stuckStep,
    ],
  );

  const handleMarkdownBodyClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      const wikiLink = target.closest<HTMLElement>("a.mw-wikilink");
      if (wikiLink) {
        event.preventDefault();
        const linkTarget = wikiLink.getAttribute("data-wikilink-target") ?? "";
        if (linkTarget) {
          onOpenSourceNote?.(linkTarget);
        }
        return;
      }

      const calloutTitle = target.closest<HTMLElement>(".callout.is-collapsible > .callout-title");
      if (calloutTitle?.parentElement) {
        const collapsed = calloutTitle.parentElement.classList.toggle("is-collapsed");
        calloutTitle.setAttribute("aria-expanded", String(!collapsed));
        return;
      }

      const copyBtn = target.closest<HTMLElement>('[data-code-copy="1"]');
      if (copyBtn) {
        const codeEl = copyBtn.closest(".mw-codeblock")?.querySelector("pre > code");
        const codeText = codeEl?.textContent ?? "";
        if (codeText && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(codeText).then(() => {
            showNotice("已复制代码块");
          });
        }
      }
    },
    [onOpenSourceNote, showNotice],
  );

  // Scoped keyboard shortcuts for fast distraction-free review
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;

      // Escape closes the inline stuck capture drawer
      if (stuckDrawerOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setStuckDrawerOpen(false);
        }
        return;
      }

      if (isEditableElement(event.target)) return;

      const lowerKey = event.key.toLowerCase();

      // Undo shortcut: z or Cmd/Ctrl+Z
      if (lowerKey === "z" && !event.shiftKey && !event.altKey) {
        if (undoStack.length > 0) {
          event.preventDefault();
          void handleUndo();
        }
        return;
      }

      // Ignore other modifier chords
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      // Replay audio: r
      if (lowerKey === "r") {
        const playable = flipped
          ? (backAudioEmbeds[0] ?? frontAudioEmbeds[0])
          : frontAudioEmbeds[0];
        if (playable) {
          event.preventDefault();
          playAudioEmbed(playable);
        }
        return;
      }

      if (!activeCard) return;

      // Respect focused interactive controls (buttons/links) on Space/Enter unless it's the stage itself
      const targetEl = event.target instanceof HTMLElement ? event.target : null;
      const isInteractiveButton =
        targetEl !== null &&
        targetEl !== stageRef.current &&
        Boolean(targetEl.closest("button, a, summary"));

      const isSpaceOrEnter = event.key === " " || event.code === "Space" || event.key === "Enter";

      if (!flipped) {
        if (isSpaceOrEnter && !isInteractiveButton) {
          event.preventDefault();
          handleReveal();
        }
        return;
      }

      // After flip: numeric shortcuts & Space/Enter
      if (settings.ratingMode === "again-good") {
        if (event.key === "1") {
          event.preventDefault();
          void handleRate(1);
        } else if (event.key === "2" || (isSpaceOrEnter && !isInteractiveButton)) {
          event.preventDefault();
          void handleRate(3);
        }
        return;
      }

      if (settings.ratingMode === "hard-easy") {
        if (event.key === "1") {
          event.preventDefault();
          void handleRate(2);
        } else if (event.key === "2" || (isSpaceOrEnter && !isInteractiveButton)) {
          event.preventDefault();
          void handleRate(4);
        }
        return;
      }

      // four-button mode: 1=Again, 2=Hard, 3=Good, 4=Easy (Space/Enter -> Good)
      if (event.key === "1") {
        event.preventDefault();
        void handleRate(1);
      } else if (event.key === "2") {
        event.preventDefault();
        void handleRate(2);
      } else if (event.key === "3" || (isSpaceOrEnter && !isInteractiveButton)) {
        event.preventDefault();
        void handleRate(3);
      } else if (event.key === "4") {
        event.preventDefault();
        void handleRate(4);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeCard,
    backAudioEmbeds,
    flipped,
    frontAudioEmbeds,
    handleRate,
    handleReveal,
    handleUndo,
    playAudioEmbed,
    settings.ratingMode,
    stuckDrawerOpen,
    undoStack.length,
  ]);

  const ratingOptions = useMemo(() => getRatingOptions(settings.ratingMode), [settings.ratingMode]);

  const totalSessionCards = completedCount + queue.length;
  const currentCardPosition = queue.length > 0 ? completedCount + 1 : totalSessionCards;

  const renderDeckNodes = (nodes: DeckSummary[]): React.ReactNode =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = !collapsedDecks.has(node.path);
      const isSelected = selectedDeckPath === node.path;

      return (
        <div key={node.path} className="mw-deck-branch">
          <div
            className="mw-deck-row"
            data-depth={node.depth}
            style={{ ["--mw-deck-depth" as string]: node.depth } as React.CSSProperties}
          >
            {hasChildren ? (
              <button
                type="button"
                className="mw-deck-chevron"
                aria-label={`${isExpanded ? "折叠" : "展开"} ${node.name}`}
                aria-expanded={isExpanded}
                onClick={() => handleToggleDeckCollapse(node.path)}
              >
                {isExpanded ? (
                  <ChevronDown size={13} aria-hidden="true" />
                ) : (
                  <ChevronRight size={13} aria-hidden="true" />
                )}
              </button>
            ) : (
              <span className="mw-deck-chevron-spacer" aria-hidden="true" />
            )}

            <button
              type="button"
              className={`mw-deck-item${isSelected ? " is-selected" : ""}`}
              title={node.path}
              aria-current={isSelected ? "page" : undefined}
              data-deck-path={node.path}
              onClick={() => handleSelectDeck(node.path)}
            >
              <span className="mw-deck-item-name">{node.name}</span>
              <span className="mw-deck-pills">
                {node.dueCount > 0 && (
                  <span className="mw-deck-pill is-due" title="待复习">
                    {node.dueCount}
                  </span>
                )}
                {node.learningCount > 0 && (
                  <span className="mw-deck-pill is-learning" title="学习中">
                    {node.learningCount}
                  </span>
                )}
                {node.newCount > 0 && (
                  <span className="mw-deck-pill is-new" title="新卡">
                    {node.newCount}
                  </span>
                )}
              </span>
            </button>
          </div>

          {hasChildren && isExpanded && renderDeckNodes(node.children)}
        </div>
      );
    });

  const renderAudioControls = (embeds: string[], side: "front" | "back") => {
    if (!activeCard || embeds.length === 0) return null;
    return (
      <div className="mw-review-audio-bar" data-testid={`review-audio-bar-${side}`}>
        {embeds.map((embed) => {
          const key = `${activeCard.notePath}::${embed}`;
          const resolvedUrl = resolvedAssets[key] ?? embed;
          const isPlaying = playingAudioKey === key;
          const filename = extractFilename(embed);

          return (
            <React.Fragment key={key}>
              <audio
                ref={(el) => {
                  if (el) audioElsRef.current.set(key, el);
                  else audioElsRef.current.delete(key);
                }}
                className="mw-review-audio-hidden"
                src={resolvedUrl}
                preload="auto"
                onPlay={() => setPlayingAudioKey(key)}
                onEnded={() => setPlayingAudioKey((cur) => (cur === key ? null : cur))}
                onPause={() => setPlayingAudioKey((cur) => (cur === key ? null : cur))}
              />
              <button
                type="button"
                className={`mw-review-audio-btn${isPlaying ? " is-playing" : ""}`}
                aria-label={`播放音频 ${filename}`}
                title={`播放音频 ${filename} (R)`}
                onClick={() => playAudioEmbed(embed)}
              >
                <Volume2 size={14} aria-hidden="true" />
                <span>播放音频</span>
                <span className="mw-review-audio-filename">{filename}</span>
              </button>
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  const renderFsrsBadge = (schedule: Fsrs7ScheduleSnapshot) => {
    const rText =
      schedule.retrievability !== null ? `${Math.round(schedule.retrievability * 100)}%` : "—";
    return (
      <div className="mw-fsrs-badge" data-testid="fsrs-memory-badge">
        <span className="mw-fsrs-chip" title="稳定度 Stability (天)">
          S <strong>{schedule.stability.toFixed(2)}d</strong>
        </span>
        <span className="mw-fsrs-chip" title="快分量稳定度 S_fast (FSRS-7)">
          S_fast <strong>{schedule.stabilityFast.toFixed(2)}d</strong>
        </span>
        <span className="mw-fsrs-chip" title="难度 Difficulty">
          D <strong>{schedule.difficulty.toFixed(2)}</strong>
        </span>
        <span className="mw-fsrs-chip" title="当前可提取率 Retrievability">
          R <strong>{rText}</strong>
        </span>
        <span className="mw-fsrs-algo">{schedule.algorithm.toUpperCase()}</span>
      </div>
    );
  };

  return (
    <div ref={containerRef} className="mw-review-container">
      <div
        className={`mw-review-view${isCompactLayout ? " is-compact" : ""}`}
        data-testid="flashcard-review-view"
        data-cram={cram ? "true" : "false"}
        data-rating-mode={settings.ratingMode}
      >
        {isCompactLayout && (sidebarOpen || scratchOpen) && (
          <div
            className="mw-review-overlay-scrim"
            aria-hidden="true"
            onClick={() => {
              setSidebarOpen(false);
              setScratchOpen(false);
            }}
          />
        )}

        {/* Left Rail: Nested Deck Tree & Review Preferences */}
        {sidebarOpen && (
          <aside className="mw-review-sidebar" aria-label="闪卡卡组导航">
            <div className="mw-review-sidebar-header">
              <h2 className="mw-review-sidebar-title">
                <Layers size={14} aria-hidden="true" />
                复习卡组
              </h2>
              <span className="mw-review-sidebar-count-legend" title="待复习 / 学习中 / 新卡">
                待·学·新
              </span>
            </div>

            <nav className="mw-review-deck-tree" aria-label="卡组目录">
              <div className="mw-deck-row is-root-all">
                <span className="mw-deck-chevron-spacer" aria-hidden="true" />
                <button
                  type="button"
                  className={`mw-deck-item${selectedDeckPath === null ? " is-selected" : ""}`}
                  aria-current={selectedDeckPath === null ? "page" : undefined}
                  data-deck-path="__all__"
                  onClick={() => handleSelectDeck(null)}
                >
                  <span className="mw-deck-item-name">全部卡组</span>
                  <span className="mw-deck-pills">
                    {rootCounts.dueCount > 0 && (
                      <span className="mw-deck-pill is-due" title="待复习">
                        {rootCounts.dueCount}
                      </span>
                    )}
                    {rootCounts.learningCount > 0 && (
                      <span className="mw-deck-pill is-learning" title="学习中">
                        {rootCounts.learningCount}
                      </span>
                    )}
                    {rootCounts.newCount > 0 && (
                      <span className="mw-deck-pill is-new" title="新卡">
                        {rootCounts.newCount}
                      </span>
                    )}
                  </span>
                </button>
              </div>

              {decksLoading ? (
                <div className="mw-deck-empty">正在扫描卡组…</div>
              ) : deckTree.length === 0 ? (
                <div className="mw-deck-empty">暂无 #flashcards 卡组</div>
              ) : (
                renderDeckNodes(deckTree)
              )}
            </nav>

            <div className="mw-review-sidebar-settings">
              <label className={`mw-review-toggle-row${cram ? " is-cram-active" : ""}`}>
                <span className="mw-review-toggle-label">
                  <Flame size={13} aria-hidden="true" />
                  临时突击模式
                </span>
                <input
                  type="checkbox"
                  aria-label="临时突击模式"
                  checked={cram}
                  onChange={(e) => {
                    setCram(e.target.checked);
                    stageRef.current?.focus({ preventScroll: true });
                  }}
                />
              </label>

              <div className="mw-review-setting-group">
                <span className="mw-review-setting-label">评分按钮模式</span>
                <div className="mw-review-segmented" role="group" aria-label="评分按钮模式">
                  <button
                    type="button"
                    className={`mw-review-segmented-btn${settings.ratingMode === "again-good" ? " is-active" : ""}`}
                    aria-pressed={settings.ratingMode === "again-good"}
                    onClick={() => {
                      updateSetting({ ratingMode: "again-good" });
                      stageRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    两键
                  </button>
                  <button
                    type="button"
                    className={`mw-review-segmented-btn${settings.ratingMode === "hard-easy" ? " is-active" : ""}`}
                    aria-pressed={settings.ratingMode === "hard-easy"}
                    onClick={() => {
                      updateSetting({ ratingMode: "hard-easy" });
                      stageRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    难易
                  </button>
                  <button
                    type="button"
                    className={`mw-review-segmented-btn${settings.ratingMode === "four-button" ? " is-active" : ""}`}
                    aria-pressed={settings.ratingMode === "four-button"}
                    onClick={() => {
                      updateSetting({ ratingMode: "four-button" });
                      stageRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    四键
                  </button>
                </div>
              </div>

              <label className="mw-review-toggle-row">
                <span>显示间隔</span>
                <input
                  type="checkbox"
                  aria-label="显示间隔"
                  checked={settings.showIntervals}
                  onChange={(e) => updateSetting({ showIntervals: e.target.checked })}
                />
              </label>

              <label className="mw-review-toggle-row">
                <span>自动播放音频</span>
                <input
                  type="checkbox"
                  aria-label="自动播放音频"
                  checked={settings.autoPlayAudio}
                  onChange={(e) => updateSetting({ autoPlayAudio: e.target.checked })}
                />
              </label>
            </div>
          </aside>
        )}

        {/* Center Stage: Editorial Flashcard Surface */}
        <main ref={stageRef} className="mw-review-stage" tabIndex={-1} aria-label="闪卡复习主区域">
          <header className="mw-review-topbar">
            <div className="mw-review-breadcrumb">
              <button
                type="button"
                className={`mw-review-action-btn mw-review-sidebar-toggle${sidebarOpen ? " is-active" : ""}`}
                aria-pressed={sidebarOpen}
                aria-label={sidebarOpen ? "收起卡组侧栏" : "展开卡组侧栏"}
                title={sidebarOpen ? "收起卡组侧栏" : "展开卡组侧栏"}
                onClick={() => {
                  setSidebarOpen((prev) => {
                    const next = !prev;
                    if (next && isCompactLayout) setScratchOpen(false);
                    return next;
                  });
                }}
              >
                {sidebarOpen ? (
                  <PanelLeftClose size={13} aria-hidden="true" />
                ) : (
                  <PanelLeftOpen size={13} aria-hidden="true" />
                )}
                <span className="mw-review-btn-label">卡组</span>
              </button>
              <span
                className="mw-review-context-text"
                title={activeCard?.context ?? selectedDeckPath ?? "全部卡组"}
              >
                {activeCard?.context ?? selectedDeckPath ?? "全部卡组"}
              </span>
              {cram && <span className="mw-review-badge is-cram">突击模式</span>}
              {activeCard && (
                <span className={`mw-review-badge is-status-${activeCard.status}`}>
                  {statusBadgeLabel(activeCard.status)}
                </span>
              )}
            </div>

            <div className="mw-review-topbar-actions">
              {totalSessionCards > 0 && (
                <span className="mw-review-counter" data-testid="review-card-counter">
                  {currentCardPosition} / {totalSessionCards}
                </span>
              )}

              {activeCard && (
                <button
                  type="button"
                  className="mw-review-action-btn"
                  title={`定位到原题：${activeCard.notePath}:${activeCard.startLine}`}
                  onClick={() => onOpenSourceNote?.(activeCard.notePath, activeCard.startLine)}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  <span className="mw-review-btn-label">定位原题</span>
                </button>
              )}

              <button
                type="button"
                className="mw-review-action-btn"
                disabled={undoStack.length === 0 || isRating}
                title="撤销上一次评分 (Z / ⌘Z)"
                onClick={() => void handleUndo()}
              >
                <Undo2 size={13} aria-hidden="true" />
                <span className="mw-review-btn-label">撤销上一次评分</span>
              </button>

              <button
                type="button"
                className={`mw-review-action-btn${scratchOpen ? " is-active" : ""}`}
                aria-pressed={scratchOpen}
                title={scratchOpen ? "收起右侧草稿纸" : "展开右侧草稿纸"}
                onClick={() => {
                  setScratchOpen((prev) => {
                    const next = !prev;
                    if (next && isCompactLayout) setSidebarOpen(false);
                    return next;
                  });
                }}
              >
                {scratchOpen ? (
                  <PanelRightClose size={13} aria-hidden="true" />
                ) : (
                  <PanelRightOpen size={13} aria-hidden="true" />
                )}
                <span className="mw-review-btn-label">草稿纸</span>
              </button>

              {onClose && (
                <button
                  type="button"
                  className="mw-review-action-btn"
                  aria-label="关闭复习工作台"
                  title="关闭复习工作台"
                  onClick={onClose}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            {totalSessionCards > 0 && (
              <div className="mw-review-progress-track" aria-hidden="true">
                <div
                  className="mw-review-progress-fill"
                  style={{
                    width: `${Math.min(100, Math.round((completedCount / totalSessionCards) * 100))}%`,
                  }}
                />
              </div>
            )}
          </header>

          {notice && (
            <div
              className={`mw-review-notice-strip${notice.tone === "error" ? " is-error" : ""}`}
              role="status"
              aria-live="polite"
              data-testid="review-notice"
            >
              {notice.text}
            </div>
          )}

          <div className="mw-review-stage-scroll">
            {queueLoading ? (
              <div className="mw-review-empty-state" data-testid="review-loading">
                <div className="mw-review-empty-icon">
                  <BookOpen size={20} aria-hidden="true" />
                </div>
                <p className="mw-review-empty-desc">正在加载复习队列…</p>
              </div>
            ) : !activeCard ? (
              <div className="mw-review-empty-state" data-testid="review-empty">
                <div className="mw-review-empty-icon">
                  <CheckCircle2 size={22} aria-hidden="true" />
                </div>
                <h3 className="mw-review-empty-title">
                  {completedCount > 0 ? "本轮复习已完成" : "当前卡组暂无待复习卡片"}
                </h3>
                <p className="mw-review-empty-desc">
                  {completedCount > 0
                    ? `已完成 ${completedCount} 张卡片${againCount > 0 ? `，其中重新巩固 ${againCount} 次` : ""}。`
                    : "所有到期卡片都已跟上节奏，你可以切换其他卡组，或开启临时突击模式重练全部卡片。"}
                </p>
                <div className="mw-review-empty-actions">
                  {!cram && (
                    <button
                      type="button"
                      className="mw-review-action-btn is-active"
                      onClick={() => setCram(true)}
                    >
                      <Flame size={13} aria-hidden="true" />
                      开启临时突击模式
                    </button>
                  )}
                  {selectedDeckPath !== null && (
                    <button
                      type="button"
                      className="mw-review-action-btn"
                      onClick={() => handleSelectDeck(null)}
                    >
                      切换到全部卡组
                    </button>
                  )}
                  {cram && completedCount > 0 && (
                    <button
                      type="button"
                      className="mw-review-action-btn"
                      onClick={() => void loadQueue(selectedDeckPath, true)}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      再来一轮突击
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="mw-review-card-column">
                <article className="mw-review-card" data-testid="review-active-card">
                  {/* Front Face */}
                  <section className="mw-review-card-face is-front" aria-label="卡片正面">
                    <div className="mw-review-face-header">
                      <span className="mw-review-face-label">问题</span>
                      <span className="mw-review-badge">
                        {cardTypeBadge(activeCard.cardType) ?? activeCard.deckPath}
                      </span>
                    </div>

                    <div
                      ref={frontBodyRef}
                      className={`mw-review-card-body mw-reading-body${frontAudioEmbeds.length > 0 ? " has-managed-audio" : ""}`}
                      data-testid="review-card-front"
                      onClick={handleMarkdownBodyClick}
                      dangerouslySetInnerHTML={{ __html: frontRendered?.html ?? "" }}
                    />

                    {renderAudioControls(frontAudioEmbeds, "front")}
                  </section>

                  {/* Back Face (revealed after flip) */}
                  {flipped && (
                    <section className="mw-review-card-face is-back" aria-label="卡片背面">
                      <div className="mw-review-face-header">
                        <span className="mw-review-face-label">参考答案</span>
                      </div>

                      <div
                        ref={backBodyRef}
                        className={`mw-review-card-body mw-reading-body${backAudioEmbeds.length > 0 ? " has-managed-audio" : ""}`}
                        data-testid="review-card-back"
                        onClick={handleMarkdownBodyClick}
                        dangerouslySetInnerHTML={{ __html: backRendered?.html ?? "" }}
                      />

                      {renderAudioControls(backAudioEmbeds, "back")}

                      {activeCard.schedule && renderFsrsBadge(activeCard.schedule)}
                    </section>
                  )}
                </article>

                {/* Reveal or Rating Controls */}
                <div className="mw-review-controls">
                  {!flipped ? (
                    <button
                      type="button"
                      className="mw-review-reveal-btn"
                      data-testid="review-reveal-btn"
                      onClick={handleReveal}
                    >
                      <span>显示答案</span>
                      <kbd className="mw-review-kbd">Space</kbd>
                    </button>
                  ) : (
                    <>
                      <div
                        className={`mw-review-rating-grid${ratingOptions.length === 4 ? " is-four" : ""}`}
                        role="group"
                        aria-label="复习评分"
                        data-testid="review-rating-buttons"
                      >
                        {ratingOptions.map((opt) => (
                          <button
                            key={opt.rating}
                            type="button"
                            className={`mw-review-rate-btn is-${opt.tone}`}
                            aria-label={opt.ariaLabel}
                            title={opt.ariaLabel}
                            disabled={isRating}
                            data-rating={opt.rating}
                            onClick={() => void handleRate(opt.rating)}
                          >
                            <span className="mw-review-rate-main">
                              <span>{opt.label}</span>
                              <kbd className="mw-review-kbd">{opt.shortcut}</kbd>
                            </span>
                            {settings.showIntervals && (
                              <span className="mw-review-rate-interval">
                                {cram
                                  ? opt.rating === 1
                                    ? "本轮重排"
                                    : "移出本轮"
                                  : estimateIntervalLabel(activeCard, opt.rating)}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>

                      <div className="mw-review-secondary-row">
                        <button
                          type="button"
                          className={`mw-review-stuck-trigger${stuckDrawerOpen ? " is-open" : ""}${recordedStuckCardIds.has(activeCard.id) ? " is-recorded" : ""}`}
                          onClick={() =>
                            stuckDrawerOpen ? setStuckDrawerOpen(false) : handleOpenStuckDrawer()
                          }
                        >
                          <AlertCircle size={14} aria-hidden="true" />
                          {recordedStuckCardIds.has(activeCard.id)
                            ? "已记为卡住 · 再次补充"
                            : "记为卡住 · 明日独立重试"}
                        </button>

                        <span className="mw-review-shortcut-hint">
                          {settings.ratingMode === "four-button"
                            ? "快捷键：1 答错 · 2 较难 · 3 记得 · 4 简单"
                            : settings.ratingMode === "hard-easy"
                              ? "快捷键：1 较难 · 2 / Space 简单"
                              : "快捷键：1 答错 · 2 / Space 记得"}
                          {activeCard.audioEmbeds.length > 0 ? " · R 重播音频" : ""}
                        </span>
                      </div>

                      {stuckDrawerOpen && (
                        <form
                          className="mw-stuck-drawer"
                          data-testid="stuck-capture-drawer"
                          data-review-stuck-drawer="true"
                          onSubmit={(e) => void handleSubmitStuck(e)}
                        >
                          <div className="mw-stuck-drawer-head">
                            <h4 className="mw-stuck-drawer-title">记录卡点 · 安排明日独立重试</h4>
                            <button
                              type="button"
                              className="mw-review-action-btn"
                              aria-label="收起卡点表单"
                              onClick={() => setStuckDrawerOpen(false)}
                            >
                              <X size={12} aria-hidden="true" />
                            </button>
                          </div>

                          <div className="mw-stuck-drawer-meta">
                            <span>来源：{activeCard.notePath}</span>
                            {activeCard.knowledgeLinks.length > 0 && (
                              <span>关联：{activeCard.knowledgeLinks.join("、")}</span>
                            )}
                          </div>

                          <div className="mw-stuck-field">
                            <label htmlFor="mw-stuck-prompt">题干 / 提问</label>
                            <input
                              id="mw-stuck-prompt"
                              type="text"
                              className="mw-stuck-input"
                              value={stuckPrompt}
                              onChange={(e) => setStuckPrompt(e.target.value)}
                            />
                          </div>

                          <div className="mw-stuck-field">
                            <label htmlFor="mw-stuck-step">卡在哪一步（可选）</label>
                            <input
                              id="mw-stuck-step"
                              type="text"
                              className="mw-stuck-input"
                              placeholder="例如：换元后忘了同步改积分上下限"
                              value={stuckStep}
                              onChange={(e) => setStuckStep(e.target.value)}
                            />
                          </div>

                          <div className="mw-stuck-field">
                            <label htmlFor="mw-stuck-attempt">
                              我的原始尝试（已自动带入右侧草稿）
                            </label>
                            <textarea
                              id="mw-stuck-attempt"
                              className="mw-stuck-textarea"
                              spellCheck={false}
                              placeholder="记录刚才写到哪一步、思路卡点…"
                              value={stuckAttemptText}
                              onChange={(e) => setStuckAttemptText(e.target.value)}
                            />
                          </div>

                          <div className="mw-stuck-drawer-actions">
                            <button
                              type="button"
                              className="mw-review-action-btn"
                              onClick={() => setStuckDrawerOpen(false)}
                            >
                              取消
                            </button>
                            <button
                              type="submit"
                              className="mw-stuck-submit-btn"
                              disabled={stuckSaving}
                            >
                              {stuckSaving ? "保存中…" : "保存并安排明日独立重试"}
                            </button>
                          </div>
                        </form>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </main>

        {/* Right Rail: Collapsible Review Scratchpad (`review-scratch.md`) */}
        {scratchOpen && (
          <aside className="mw-review-scratch-rail" aria-label="右侧复习草稿纸">
            <ReviewScratchpad backend={backend} onDraftChange={setScratchDraft} />
          </aside>
        )}
      </div>
    </div>
  );
};
