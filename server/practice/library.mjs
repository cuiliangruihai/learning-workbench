import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIllustrations } from './illustrations.mjs';
import { createNavigation } from './navigation.mjs';
import { PracticeInkStore } from './ink-store.mjs';
import { MOCK_QUESTIONS, createInitialMockState } from './mock-data.mjs';
import { loadVaultQuestions } from './parser.mjs';
import { PracticeStore, buildSubjectSummaries } from './store.mjs';
import { appendCustomQuestion } from './vault-files.mjs';

const defaultMockStatePath = fileURLToPath(
  new URL('../../work/practice-mock-state.json', import.meta.url),
);

// A version always travels with the list it identifies. Progress and due
// counts are read separately, even when the client can reuse that list.
function catalog(questions) {
  const questionsById = new Map();
  for (const q of questions) questionsById.set(q.id, q);
  return { questions, questionsById, questionsVersion: randomUUID() };
}

function openVault(vaultDir, watchVault) {
  const parsedFiles = new Map();
  let current;
  let watcher;
  const checkDir = path.join(vaultDir, 'check');
  if (watchVault && fs.existsSync(checkDir)) {
    try {
      watcher = fs.watch(checkDir, { recursive: true }, () => {
        current = undefined;
      });
      watcher.on('error', () => {
        current = undefined;
        try {
          watcher?.close();
        } catch {
          // Watcher may already be closed after filesystem errors.
        }
        watcher = undefined;
      });
      watcher.unref?.();
    } catch {
      // Manual refresh still works on filesystems without recursive watching.
    }
  }
  return {
    read(refresh = false) {
      if (refresh || !current) {
        current = catalog(loadVaultQuestions(vaultDir, parsedFiles));
      }
      return current;
    },
    close() {
      try {
        watcher?.close();
      } catch {
        // Ignore close errors if the watcher already terminated.
      }
      watcher = undefined;
    },
  };
}

function createBank(source, store, ink, readCatalog) {
  function snapshot(refresh) {
    const list = readCatalog(refresh);
    const state = store.getState();
    return {
      questions: list.questions,
      questionsVersion: list.questionsVersion,
      state,
      subjects: buildSubjectSummaries(list.questions, state),
    };
  }

  function withSubjects(progress) {
    return { progress, subjects: snapshot().subjects };
  }

  function defaultInFsrs(questionId) {
    return readCatalog().questionsById.get(questionId)?.defaultInFsrs ?? false;
  }

  return {
    source,
    statePath: store.statePath,
    ink,
    readForIllustrations() {
      const list = readCatalog();
      return {
        questions: list.questions,
        questionsById: list.questionsById,
        progress: store.getState().progress,
      };
    },
    summary(refresh) {
      const { subjects } = snapshot(refresh);
      return {
        source,
        subjects: subjects.map(({ decks, ...counts }) => ({
          ...counts,
          deckCount: decks.length,
        })),
      };
    },
    bootstrap({ refresh, knownQuestions } = {}) {
      const result = snapshot(refresh);
      if (!refresh && knownQuestions === result.questionsVersion) {
        delete result.questions;
      }
      return result;
    },
    recordAttempt(input) {
      let inkSnapshotId;
      if (input.inkDocument != null) {
        store.getState();
        try {
          inkSnapshotId = ink.saveSnapshot(input.inkDocument, {
            skipEmpty: true,
          });
        } catch (error) {
          error.status ||= 400;
          throw error;
        }
      }
      let progress;
      try {
        progress = store.recordAttempt({
          ...input,
          inkSnapshotId,
          defaultInFsrs: defaultInFsrs(input.questionId),
        });
      } catch (error) {
        if (inkSnapshotId) ink.discardSnapshot(inkSnapshotId);
        throw error;
      }
      return withSubjects(progress);
    },
    updateAttemptMeta(input) {
      return withSubjects(
        store.updateAttemptMeta(input.questionId, input.attemptId, input),
      );
    },
    toggleFsrs({ questionId, enabled }) {
      return withSubjects(
        store.toggleFsrs(
          questionId,
          Boolean(enabled),
          defaultInFsrs(questionId),
        ),
      );
    },
    resolveMistake({ questionId, resolved }) {
      return withSubjects(store.resolveMistake(questionId, Boolean(resolved)));
    },
    saveDraft({ questionId, draftText, draftSketch }) {
      return { progress: store.saveDraft(questionId, draftText, draftSketch) };
    },
    toggleStar({ questionId, starred }) {
      return { progress: store.toggleStar(questionId, Boolean(starred)) };
    },
    recordSession(input) {
      return { session: store.recordSession(input) };
    },
    updateSettings(input) {
      return { settings: store.updateSettings(input) };
    },
  };
}

export function createPracticeLibrary(vaultDir, options) {
  const vaultStatePath =
    options.statePath || path.join(vaultDir, '.myworld', 'practice-state.json');
  const mockStore = new PracticeStore(
    vaultDir,
    options.mockStatePath || defaultMockStatePath,
    createInitialMockState,
  );
  const mockDir = path.dirname(mockStore.statePath);
  const separateInk =
    mockDir === path.dirname(vaultStatePath) ||
    path.basename(mockStore.statePath).includes('mock');
  const mockInk = new PracticeInkStore(mockStore.statePath, {
    inkDir:
      options.mockInkDir ||
      (separateInk ? path.join(mockDir, 'practice-mock-ink') : undefined),
  });
  const mockRoadmapsPath =
    options.mockRoadmapsPath ||
    path.join(mockDir, 'practice-mock-roadmaps.json');

  let roadmapsStore = null;
  let roadmapsPromise = null;
  async function getRoadmaps() {
    if (roadmapsStore) return roadmapsStore;
    roadmapsPromise ??= import('./roadmaps.mjs').then(
      ({ createRoadmapStore }) => {
        roadmapsStore = createRoadmapStore({ vaultDir, mockRoadmapsPath });
        return roadmapsStore;
      },
    );
    return roadmapsPromise;
  }

  let vaultStore = null;
  let files = null;
  let vaultBank = null;
  function getVault() {
    if (!vaultBank) {
      vaultStore = new PracticeStore(vaultDir, options.statePath);
      const vaultInk = new PracticeInkStore(vaultStore.statePath, {
        inkDir: options.vaultInkDir,
      });
      files = openVault(vaultDir, options.watchVault ?? true);
      vaultBank = createBank('vault', vaultStore, vaultInk, files.read);
    }
    return vaultBank;
  }

  const mockCatalog = catalog(MOCK_QUESTIONS);
  const mock = createBank('mock', mockStore, mockInk, () => mockCatalog);
  const forSource = (source) => (source === 'mock' ? mock : getVault());
  const illustrations = createIllustrations((source) =>
    forSource(source).readForIllustrations(),
  );
  const navigation = createNavigation();

  return {
    forSource,
    getRoadmaps,
    illustrations,
    navigation,
    close() {
      files?.close();
    },
    resetMock() {
      mockStore.resetState();
      illustrations.clear('mock');
      mockInk.resetAll();
      if (roadmapsStore) {
        roadmapsStore.resetMock();
      } else if (fs.existsSync(mockRoadmapsPath)) {
        fs.unlinkSync(mockRoadmapsPath);
      }
      return mock;
    },
    createQuestion(input) {
      const vault = getVault();
      // Bootstrap needs progress. Fail before appending a question the user might retry.
      vaultStore.getState();
      const sourcePath = appendCustomQuestion(vaultDir, input);
      const { questions } = files.read(true);
      if (input.addToFsrs) {
        const stem = input.stem.trim().slice(0, 20);
        const created = questions.find(
          (q) => q.sourcePath === sourcePath && q.stem.includes(stem),
        );
        if (created) vaultStore.toggleFsrs(created.id, true, true);
      }
      return { sourcePath, ...vault.bootstrap() };
    },
  };
}
