import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { writeRawJsonAtomic } from './atomic-json.mjs';
import { subscribeStream } from './event-stream.mjs';
import { createProposalStore } from './proposals.mjs';

let agentToolsPromise;
function loadAgentTools() {
  agentToolsPromise ??= import('./agent-tools.mjs');
  return agentToolsPromise;
}

const PAGE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const ALLOWED_VIEWS = new Set([
  'home',
  'practice',
  'english',
  'insights',
  'books',
  'editor',
  'illustration',
]);
const ALLOWED_PHASES = new Set([
  'answering',
  'reviewing',
  'approach_drill',
  'idle',
]);

function parseSubscribeTarget(params) {
  if (!params.size) return 'home';
  if (params.size === 1) {
    const pageId = params.get('pageId');
    return typeof pageId === 'string' && PAGE_ID_RE.test(pageId)
      ? { pageId }
      : null;
  }
  if (params.size !== 2) return null;
  const source = params.get('source');
  const questionId = params.get('questionId');
  if (
    (source !== 'mock' && source !== 'vault') ||
    typeof questionId !== 'string' ||
    questionId.length < 1 ||
    questionId.length > 256
  ) {
    return null;
  }
  return { source, questionId };
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function summarize(q, progress) {
  const { id, subject, deck, kind, stem, knowledgeLinks } = q;
  return {
    id,
    subject,
    deck,
    kind,
    stem: stem.slice(0, 180),
    knowledgeLinks: knowledgeLinks.slice(0, 10),
    attempted: Boolean(progress?.attempts?.length),
    mistake: Boolean(progress?.mistakeActive),
  };
}

function evidence(attempt) {
  return {
    outcome: attempt.outcome,
    usedHint: attempt.usedHint ?? null,
    timestamp: attempt.timestamp,
  };
}

function list(
  questions,
  progress,
  { source, scope, query, limit, offset },
  viewers,
) {
  const items = [];
  let total = 0;
  const term = query?.toLowerCase();
  for (const q of questions) {
    if (
      scope === 'reviewing' &&
      !viewers.has(keyOf({ source, questionId: q.id }))
    )
      continue;
    const record = Object.hasOwn(progress, q.id) ? progress[q.id] : undefined;
    if (scope === 'mistakes' && !record?.mistakeActive) continue;
    if (scope === 'unattempted' && record?.attempts?.length) continue;
    if (
      term &&
      ![q.subject, q.deck, q.stem, ...q.knowledgeLinks].some((s) =>
        s.toLowerCase().includes(term),
      )
    )
      continue;
    if (total >= offset && items.length < limit)
      items.push(summarize(q, record));
    total++;
  }
  return {
    items,
    total,
    nextOffset: offset + limit < total ? offset + limit : null,
  };
}

function keyOf(place) {
  if (place === 'home') return 'home';
  if ('pageId' in place) return 'page:' + place.pageId;
  return place.source + ':' + place.questionId;
}

function collectMistakeReasons(record) {
  const reasons = new Set();
  for (const att of record?.attempts ?? []) {
    for (const reason of att.mistakeReasons ?? []) {
      if (typeof reason === 'string' && reason.trim()) {
        reasons.add(reason.trim());
      }
    }
  }
  return [...reasons];
}

function collectRecentNotes(record, limit = 5) {
  const notes = [];
  const attempts = record?.attempts ?? [];
  for (let i = attempts.length - 1; i >= 0 && notes.length < limit; i--) {
    const note = attempts[i]?.note;
    if (typeof note === 'string' && note.trim()) {
      notes.push(note.trim().slice(0, 300));
    }
  }
  return notes;
}

function buildMistakeClusters(questions, progress) {
  const reasonMap = new Map();
  const linkMap = new Map();

  for (const q of questions) {
    const record = Object.hasOwn(progress, q.id) ? progress[q.id] : undefined;
    const reasons = collectMistakeReasons(record);
    const hasMistake = Boolean(
      record?.mistakeActive ||
      record?.attempts?.some((a) => a.outcome !== 'correct'),
    );

    if (hasMistake) {
      for (const reason of reasons) {
        let bucket = reasonMap.get(reason);
        if (!bucket) {
          bucket = {
            reason,
            count: 0,
            questionIds: new Set(),
            subjects: new Set(),
          };
          reasonMap.set(reason, bucket);
        }
        bucket.count += 1;
        bucket.questionIds.add(q.id);
        bucket.subjects.add(q.subject);
      }
    }

    for (const link of q.knowledgeLinks ?? []) {
      if (!link) continue;
      let bucket = linkMap.get(link);
      if (!bucket) {
        bucket = {
          link,
          mistakeCount: 0,
          totalCount: 0,
          reasons: new Set(),
          questionIds: new Set(),
        };
        linkMap.set(link, bucket);
      }
      bucket.totalCount += 1;
      if (hasMistake) {
        bucket.mistakeCount += 1;
        bucket.questionIds.add(q.id);
        for (const r of reasons) bucket.reasons.add(r);
      }
    }
  }

  const byReason = [...reasonMap.values()]
    .sort(
      (a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN'),
    )
    .slice(0, 10)
    .map((entry) => ({
      reason: entry.reason,
      count: entry.count,
      questionIds: [...entry.questionIds].slice(0, 12),
      subjects: [...entry.subjects],
    }));

  const byKnowledgeLink = [...linkMap.values()]
    .filter((entry) => entry.mistakeCount > 0)
    .sort(
      (a, b) =>
        b.mistakeCount - a.mistakeCount ||
        a.link.localeCompare(b.link, 'zh-CN'),
    )
    .slice(0, 12)
    .map((entry) => ({
      link: entry.link,
      mistakeCount: entry.mistakeCount,
      totalCount: entry.totalCount,
      reasons: [...entry.reasons],
      questionIds: [...entry.questionIds].slice(0, 12),
    }));

  return { byReason, byKnowledgeLink };
}

function buildRecentNotesAcrossBank(questions, progress, limit = 10) {
  const entries = [];
  for (const q of questions) {
    const record = Object.hasOwn(progress, q.id) ? progress[q.id] : undefined;
    for (const att of record?.attempts ?? []) {
      const note = typeof att.note === 'string' ? att.note.trim() : '';
      const reasons = Array.isArray(att.mistakeReasons)
        ? att.mistakeReasons.filter((r) => typeof r === 'string' && r.trim())
        : [];
      if (!note && reasons.length === 0) continue;
      entries.push({
        questionId: q.id,
        subject: q.subject,
        deck: q.deck,
        ...(note ? { note: note.slice(0, 300) } : {}),
        mistakeReasons: reasons,
        outcome: att.outcome,
        timestamp: att.timestamp,
      });
    }
  }
  entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return entries.slice(0, limit);
}

function sanitizeBookContext(rawBook, now) {
  if (!rawBook || typeof rawBook !== 'object') return null;
  const title =
    typeof rawBook.title === 'string' ? rawBook.title.trim().slice(0, 160) : '';
  if (!title) return null;
  const book = { title, updatedAt: now };
  if (typeof rawBook.bookKey === 'string' && rawBook.bookKey.trim()) {
    // Strip path traversal or leading filesystem roots to keep boundary clean.
    const cleanKey = rawBook.bookKey
      .trim()
      .replace(/^\/+/, '')
      .split('/')
      .filter((seg) => seg && seg !== '..' && seg !== '.')
      .slice(-3)
      .join('/')
      .slice(0, 160);
    if (cleanKey) book.bookKey = cleanKey;
  }
  if (Number.isInteger(rawBook.page) && rawBook.page > 0) {
    book.page = rawBook.page;
  }
  if (Number.isInteger(rawBook.totalPages) && rawBook.totalPages > 0) {
    book.totalPages = rawBook.totalPages;
  }
  if (typeof rawBook.selectedText === 'string' && rawBook.selectedText.trim()) {
    book.selectedText = rawBook.selectedText.trim().slice(0, 1000);
  }
  return book;
}

export function createIllustrations(readBank, options = {}) {
  const persistPath =
    typeof options?.persistPath === 'string' && options.persistPath.trim()
      ? options.persistPath.trim()
      : null;
  const storage = options?.storage ?? null;
  const ensuredDirs = new Set();
  const diagrams = new Map();
  const viewers = new Map();
  const studyContextBySource = new Map();
  const proposals =
    options?.proposals ??
    createProposalStore({ persistPath: options?.proposalsPersistPath });

  function loadPersistedDiagrams() {
    let rawEntries = null;
    if (storage?.load) {
      rawEntries = storage.load();
    } else if (persistPath && fs.existsSync(persistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
        rawEntries = parsed?.entries ?? parsed;
      } catch {
        rawEntries = null;
      }
    }
    if (!rawEntries) return;
    const iterable =
      rawEntries instanceof Map
        ? rawEntries.entries()
        : typeof rawEntries === 'object'
          ? Object.entries(rawEntries)
          : [];
    for (const [key, entry] of iterable) {
      if (
        typeof key === 'string' &&
        entry &&
        typeof entry === 'object' &&
        typeof entry.revision === 'string' &&
        entry.diagram &&
        typeof entry.diagram === 'object' &&
        typeof entry.diagram.title === 'string'
      ) {
        diagrams.set(key, {
          revision: entry.revision,
          diagram: entry.diagram,
        });
      }
    }
  }

  function persistDiagrams() {
    const entries = Object.fromEntries(diagrams.entries());
    if (storage?.save) {
      storage.save(entries);
      return;
    }
    if (!persistPath) return;
    writeRawJsonAtomic(
      persistPath,
      JSON.stringify({ version: 1, entries }, null, 2),
      ensuredDirs,
    );
  }

  loadPersistedDiagrams();

  const read = (key) => diagrams.get(key) ?? { revision: null, diagram: null };
  const event = (key) => 'data: ' + JSON.stringify(read(key)) + '\n\n';

  function broadcast(key) {
    const data = event(key);
    for (const viewer of [...(viewers.get(key) ?? [])]) {
      viewer.writeSafe(data);
    }
  }

  function subscribe(params, res) {
    const parsed = parseSubscribeTarget(params);
    if (!parsed) {
      res.writeHead(204).end();
      return;
    }
    const key = keyOf(parsed);
    const group = viewers.get(key) ?? new Set();
    subscribeStream(res, group, event(key), () => viewers.delete(key));
    if (group.size) viewers.set(key, group);
  }

  function update(key, diagram, { skipPersist = false } = {}) {
    if (diagram) {
      if (!diagrams.has(key) && diagrams.size >= 100)
        fail(429, '图解已达 100 张，请先移除不用的图解。');
      if (Buffer.byteLength(JSON.stringify(diagram)) > 128 * 1024)
        fail(413, '图解超过 128 KiB，请减少帧数或图形。');
      diagrams.set(key, { diagram, revision: randomUUID() });
    } else {
      diagrams.delete(key);
    }
    if (!skipPersist) persistDiagrams();
    broadcast(key);
    return { revision: read(key).revision };
  }

  function clear(source) {
    let changed = false;
    for (const key of [...diagrams.keys()]) {
      if (key.startsWith(source + ':')) {
        update(key, null, { skipPersist: true });
        changed = true;
      }
    }
    if (changed) persistDiagrams();
    studyContextBySource.delete(source);
    proposals.clear(source);
  }

  function removePage(pageId) {
    if (typeof pageId !== 'string' || !PAGE_ID_RE.test(pageId))
      fail(400, '请检查临时图解页 ID。');
    return update('page:' + pageId, null);
  }

  function updateStudyContext(input) {
    if (!input || typeof input !== 'object') {
      fail(400, '请提供有效的学习上下文数据。');
    }
    const src = input.source === 'mock' ? 'mock' : 'vault';
    const prev = studyContextBySource.get(src) ?? {
      view: null,
      questionId: null,
      phase: null,
      book: null,
      updatedAt: null,
    };
    const now = new Date().toISOString();
    const next = { ...prev, updatedAt: now };

    if (Object.hasOwn(input, 'view')) {
      if (input.view === null) next.view = null;
      else if (typeof input.view === 'string' && ALLOWED_VIEWS.has(input.view))
        next.view = input.view;
      else fail(400, '无效的视图名称。');
    }
    if (Object.hasOwn(input, 'questionId')) {
      if (input.questionId === null || input.questionId === '') {
        next.questionId = null;
      } else if (
        typeof input.questionId === 'string' &&
        input.questionId.length <= 256
      ) {
        next.questionId = input.questionId;
      } else {
        fail(400, '无效的题目 ID。');
      }
    }
    if (Object.hasOwn(input, 'phase')) {
      if (input.phase === null) next.phase = null;
      else if (
        typeof input.phase === 'string' &&
        ALLOWED_PHASES.has(input.phase)
      ) {
        next.phase = input.phase;
      } else {
        fail(400, '无效的练习阶段。');
      }
    }
    if (Object.hasOwn(input, 'book')) {
      next.book =
        input.book === null ? null : sanitizeBookContext(input.book, now);
    }

    studyContextBySource.set(src, next);
    return { ok: true, updatedAt: now };
  }

  function getStudyContext(src) {
    if (src !== 'mock' && src !== 'vault') {
      fail(400, '请检查题库来源。');
    }
    const bank = readBank
      ? readBank(src)
      : { questions: [], questionsById: new Map(), progress: {} };
    const { questions = [], questionsById, progress = {} } = bank;
    const pushed = studyContextBySource.get(src) ?? null;

    const prefix = src + ':';
    const reviewingQuestionIds = [];
    for (const key of viewers.keys()) {
      if (key.startsWith(prefix)) {
        reviewingQuestionIds.push(key.slice(prefix.length));
      }
    }
    if (
      pushed?.questionId &&
      pushed.phase === 'reviewing' &&
      !reviewingQuestionIds.includes(pushed.questionId)
    ) {
      reviewingQuestionIds.unshift(pushed.questionId);
    }

    const activeId = pushed?.questionId ?? reviewingQuestionIds[0] ?? null;
    const activeQ = activeId
      ? (questionsById?.get(activeId) ??
        questions.find((item) => item.id === activeId) ??
        null)
      : null;
    let activeQuestion = null;
    if (activeQ) {
      const record = Object.hasOwn(progress, activeQ.id)
        ? progress[activeQ.id]
        : undefined;
      activeQuestion = {
        ...summarize(activeQ, record),
        phase:
          pushed?.questionId === activeQ.id
            ? (pushed.phase ?? 'reviewing')
            : 'reviewing',
        mistakeReasons: collectMistakeReasons(record),
        recentNotes: collectRecentNotes(record, 5),
        attempts: (record?.attempts ?? []).slice(-5).map(evidence),
      };
    }

    const mistakeClusters = buildMistakeClusters(questions, progress);
    const recentNotes = buildRecentNotesAcrossBank(questions, progress, 10);
    const { pendingCount } = proposals.listProposals(src, 'pending');

    return {
      source: src,
      activeView: pushed?.view ?? null,
      activeQuestion,
      reviewingQuestionIds,
      activeBook: pushed?.book ?? null,
      recentNotes,
      mistakeClusters,
      pendingProposalCount: pendingCount,
      updatedAt: pushed?.updatedAt ?? null,
    };
  }

  async function call(name, body) {
    const { tools } = await loadAgentTools();
    if (!Object.hasOwn(tools, name)) fail(404, '没有此工具。');
    const input = tools[name].inputSchema.safeParse(body);
    if (!input.success) fail(400, '请检查工具参数和题库来源。');
    const args = input.data;
    if (name === 'get_illustration') return read(keyOf(args.target));
    if (name === 'set_illustration') {
      const key = keyOf(args.target);
      if ((args.revision ?? null) !== read(key).revision)
        fail(409, '图解已变化，请重新读取后再更新。');
      if (
        args.diagram &&
        args.target !== 'home' &&
        !('pageId' in args.target)
      ) {
        const bank = readBank(args.target.source);
        const exists = bank.questionsById
          ? bank.questionsById.has(args.target.questionId)
          : bank.questions.some((q) => q.id === args.target.questionId);
        if (!exists) fail(404, '当前题库中没有该题，请重新选题。');
      }
      return update(key, args.diagram);
    }
    if (name === 'get_study_context') return getStudyContext(args.source);
    if (name === 'propose_learning_unit') {
      return { proposal: proposals.createProposal(args) };
    }
    if (name === 'list_proposals') {
      return proposals.listProposals(args.source, args.status);
    }
    const { questions, questionsById, progress } = readBank(args.source);
    if (name === 'list_questions')
      return list(questions, progress, args, viewers);
    const q = questionsById
      ? questionsById.get(args.questionId)
      : questions.find((item) => item.id === args.questionId);
    if (!q) fail(404, '当前题库中没有该题，请重新选题。');
    const record = Object.hasOwn(progress, q.id) ? progress[q.id] : undefined;
    const base = {
      ...summarize(q, record),
      stem: q.stem,
      payload: q.payload,
      correctAnswer: q.correctAnswer,
      explanation: q.explanation,
      attempts: (record?.attempts ?? []).slice(-5).map(evidence),
    };
    if (!args.includeContext) return base;
    const clusters = buildMistakeClusters(questions, progress);
    const linkSet = new Set(q.knowledgeLinks ?? []);
    return {
      ...base,
      context: {
        mistakeReasons: collectMistakeReasons(record),
        recentNotes: collectRecentNotes(record, 5),
        relatedMistakeCluster: clusters.byKnowledgeLink.filter((c) =>
          linkSet.has(c.link),
        ),
      },
    };
  }

  return {
    call,
    clear,
    removePage,
    subscribe,
    updateStudyContext,
    getStudyContext,
    proposals,
  };
}
