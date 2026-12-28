import { useCallback, useEffect, useRef, useState } from "react";
import {
  countDocumentStrokes,
  createEmptyInkDocument,
  deleteLocalInkDraft,
  loadLocalInkDraft,
  saveLocalInkDraft,
  type InkDocumentV1,
  type InkEngine,
  type InkPaperTemplate,
} from "@/practice/ink";
import { practiceApi } from "../api";
import type { DataSourceMode } from "../types";

export type InkDraftSaveStatus = "saved" | "saving" | "local";

export const SAVE_STATUS_LABELS: Record<InkDraftSaveStatus, string> = {
  saved: "已保存",
  saving: "保存中…",
  local: "本地已存",
};

const LOCAL_SAVE_DEBOUNCE_MS = 250;
const SERVER_SAVE_DEBOUNCE_MS = 1200;

export interface InkDraftStoragePort {
  loadLocal(scope: DataSourceMode, questionId: string): Promise<InkDocumentV1 | null>;
  saveLocal(scope: DataSourceMode, questionId: string, doc: InkDocumentV1): Promise<void>;
  deleteLocal(scope: DataSourceMode, questionId: string): Promise<void>;
  loadServer(
    scope: DataSourceMode,
    questionId: string,
  ): Promise<{ ok: true; document: InkDocumentV1 | null } | { ok: false; document: null }>;
  saveServer(scope: DataSourceMode, questionId: string, doc: InkDocumentV1 | null): Promise<void>;
}

const defaultInkDraftStorage: InkDraftStoragePort = {
  loadLocal: loadLocalInkDraft,
  saveLocal: saveLocalInkDraft,
  deleteLocal: deleteLocalInkDraft,
  async loadServer(scope, questionId) {
    try {
      const res = await practiceApi[scope].getInkDraft(questionId);
      return { ok: true, document: res?.document ?? null };
    } catch {
      return { ok: false, document: null };
    }
  },
  async saveServer(scope, questionId, doc) {
    await practiceApi[scope].saveInkDraft(questionId, doc);
  },
};

export function shouldPreferServerDraft(
  serverDoc: InkDocumentV1,
  localDoc: InkDocumentV1 | null,
): boolean {
  if (!localDoc) return true;
  const serverTs = Date.parse(serverDoc.updatedAt || "");
  const localTs = Date.parse(localDoc.updatedAt || "");
  if (Number.isFinite(serverTs) && Number.isFinite(localTs)) {
    if (serverTs !== localTs) return serverTs > localTs;
  }
  return countDocumentStrokes(localDoc) === 0 && countDocumentStrokes(serverDoc) > 0;
}

export interface UseInkDraftPersistenceOptions {
  engine: InkEngine | null;
  source: DataSourceMode;
  questionId: string;
  defaultPaper: InkPaperTemplate;
  worldDims: { width: number; height: number };
  onHasInkChange?: (hasInk: boolean) => void;
  storage?: InkDraftStoragePort;
}

export interface InkDraftPersistenceController {
  saveStatus: InkDraftSaveStatus;
  handleDocumentChange: (doc: InkDocumentV1) => void;
  updateHasInk: (hasInk: boolean) => void;
  flushDraft: () => Promise<void>;
}

/**
 * Deep module managing dual-tier (IndexedDB + server) ink draft persistence:
 * - Instant local hydration followed by timestamp-reconciled server hydration
 * - Debounced local (250ms) and server (1200ms) saves with dirty/cancellation guards
 * - Guaranteed pending-write flush on question change, pagehide, and unmount
 */
export function useInkDraftPersistence({
  engine,
  source,
  questionId,
  defaultPaper,
  worldDims,
  onHasInkChange,
  storage = defaultInkDraftStorage,
}: UseInkDraftPersistenceOptions): InkDraftPersistenceController {
  const [saveStatus, setSaveStatus] = useState<InkDraftSaveStatus>("saved");

  const mountedRef = useRef(true);
  const sourceRef = useRef(source);
  const questionIdRef = useRef(questionId);
  const defaultPaperRef = useRef(defaultPaper);
  const worldDimsRef = useRef(worldDims);
  const onHasInkChangeRef = useRef(onHasInkChange);
  const storageRef = useRef(storage);

  sourceRef.current = source;
  questionIdRef.current = questionId;
  defaultPaperRef.current = defaultPaper;
  worldDimsRef.current = worldDims;
  onHasInkChangeRef.current = onHasInkChange;
  storageRef.current = storage;

  const localTimerRef = useRef<number | null>(null);
  const serverTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{
    scope: DataSourceMode;
    questionId: string;
    doc: InkDocumentV1 | null;
  } | null>(null);
  const dirtyForCurrentRef = useRef(false);
  const prevHasInkRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateHasInk = useCallback((next: boolean) => {
    if (prevHasInkRef.current !== next) {
      prevHasInkRef.current = next;
      onHasInkChangeRef.current?.(next);
    }
  }, []);

  const persistLocalNow = useCallback(
    async (scope: DataSourceMode, qId: string, doc: InkDocumentV1 | null) => {
      try {
        if (doc && countDocumentStrokes(doc) > 0) {
          await storageRef.current.saveLocal(scope, qId, doc);
        } else {
          await storageRef.current.deleteLocal(scope, qId);
        }
      } catch {
        // Ignore storage failures in private browsing.
      }
    },
    [],
  );

  const persistServerNow = useCallback(
    async (scope: DataSourceMode, qId: string, doc: InkDocumentV1 | null) => {
      const isStillActive = () =>
        mountedRef.current && sourceRef.current === scope && questionIdRef.current === qId;
      if (isStillActive()) setSaveStatus("saving");
      try {
        await storageRef.current.saveServer(
          scope,
          qId,
          doc && countDocumentStrokes(doc) > 0 ? doc : null,
        );
        if (isStillActive()) setSaveStatus("saved");
      } catch {
        if (isStillActive()) setSaveStatus("local");
      }
    },
    [],
  );

  const flushDraft = useCallback(async () => {
    if (localTimerRef.current !== null) {
      window.clearTimeout(localTimerRef.current);
      localTimerRef.current = null;
    }
    if (serverTimerRef.current !== null) {
      window.clearTimeout(serverTimerRef.current);
      serverTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (!pending) return;

    await Promise.all([
      persistLocalNow(pending.scope, pending.questionId, pending.doc),
      persistServerNow(pending.scope, pending.questionId, pending.doc),
    ]);
  }, [persistLocalNow, persistServerNow]);

  const handleDocumentChange = useCallback(
    (doc: InkDocumentV1) => {
      dirtyForCurrentRef.current = true;
      const activeScope = sourceRef.current;
      const activeQId = questionIdRef.current;
      const hasStrokes = countDocumentStrokes(doc) > 0;
      const normalizedDoc = hasStrokes ? doc : null;
      updateHasInk(hasStrokes);

      pendingDraftRef.current = {
        scope: activeScope,
        questionId: activeQId,
        doc: normalizedDoc,
      };
      setSaveStatus("local");

      if (localTimerRef.current !== null) {
        window.clearTimeout(localTimerRef.current);
      }
      localTimerRef.current = window.setTimeout(() => {
        localTimerRef.current = null;
        void persistLocalNow(activeScope, activeQId, normalizedDoc);
      }, LOCAL_SAVE_DEBOUNCE_MS);

      if (serverTimerRef.current !== null) {
        window.clearTimeout(serverTimerRef.current);
      }
      serverTimerRef.current = window.setTimeout(() => {
        serverTimerRef.current = null;
        if (
          pendingDraftRef.current?.scope === activeScope &&
          pendingDraftRef.current?.questionId === activeQId
        ) {
          pendingDraftRef.current = null;
        }
        void persistServerNow(activeScope, activeQId, normalizedDoc);
      }, SERVER_SAVE_DEBOUNCE_MS);
    },
    [persistLocalNow, persistServerNow, updateHasInk],
  );

  useEffect(() => {
    const onPageHide = () => {
      void flushDraft();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      void flushDraft();
    };
  }, [flushDraft]);

  // Hydrate draft instantaneously from IndexedDB while reconciling newer server draft.
  useEffect(() => {
    if (!engine) return;

    void flushDraft();

    let cancelled = false;
    dirtyForCurrentRef.current = false;
    prevHasInkRef.current = false;
    onHasInkChangeRef.current?.(false);

    const blank = createEmptyInkDocument(defaultPaperRef.current, worldDimsRef.current);
    engine.loadDocument(blank);
    setSaveStatus("saved");

    const serverPromise = storageRef.current.loadServer(source, questionId);

    void (async () => {
      const localDoc = await storageRef.current.loadLocal(source, questionId).catch(() => null);
      if (cancelled || dirtyForCurrentRef.current) return;

      if (localDoc && countDocumentStrokes(localDoc) > 0) {
        engine.loadDocument(localDoc);
        updateHasInk(true);
        setSaveStatus("local");
      }

      const serverRes = await serverPromise;
      if (cancelled || dirtyForCurrentRef.current) return;

      const serverDoc = serverRes.document;
      if (serverDoc && shouldPreferServerDraft(serverDoc, localDoc)) {
        engine.loadDocument(serverDoc);
        updateHasInk(countDocumentStrokes(serverDoc) > 0);
        setSaveStatus("saved");
        void storageRef.current.saveLocal(source, questionId, serverDoc).catch(() => {});
      } else if (localDoc && countDocumentStrokes(localDoc) > 0) {
        setSaveStatus("local");
        if (serverRes.ok && !serverDoc) {
          void persistServerNow(source, questionId, localDoc);
        }
      } else {
        setSaveStatus("saved");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [engine, source, questionId, flushDraft, persistServerNow, updateHasInk]);

  return {
    saveStatus,
    handleDocumentChange,
    updateHasInk,
    flushDraft,
  };
}
