import { randomUUID } from 'node:crypto';
import { target, tools } from './agent-tools.mjs';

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
    const record = progress[q.id];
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
  return place === 'home' ? place : place.source + ':' + place.questionId;
}

export function createIllustrations(readBank) {
  const diagrams = new Map();
  const viewers = new Map();
  const read = (key) => diagrams.get(key) ?? { revision: null, diagram: null };
  const event = (key) => 'data: ' + JSON.stringify(read(key)) + '\n\n';

  function subscribe(params, res) {
    const parsed = target.safeParse(
      params.size ? Object.fromEntries(params) : 'home',
    );
    if (!parsed.success) {
      res.writeHead(204).end();
      return;
    }
    const key = keyOf(parsed.data);
    const group = viewers.get(key) ?? new Set();
    group.add(res);
    viewers.set(key, group);
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.write(event(key));
    // Do not let an idle stream prevent the local HTTP server from shutting down.
    const server = res.socket.server;
    const timer = setInterval(() => {
      if (!server.listening) res.end();
      else res.write(': keepalive\n\n');
    }, 5000);
    res.once('close', () => {
      clearInterval(timer);
      group.delete(res);
      if (!group.size) viewers.delete(key);
    });
  }

  function update(key, diagram) {
    if (diagram) {
      if (!diagrams.has(key) && diagrams.size >= 100)
        fail(429, '图解已达 100 张，请先移除不用的图解。');
      if (Buffer.byteLength(JSON.stringify(diagram)) > 128 * 1024)
        fail(413, '图解超过 128 KiB，请减少帧数或图形。');
      diagrams.set(key, { diagram, revision: randomUUID() });
    } else {
      diagrams.delete(key);
    }
    const data = event(key);
    for (const res of viewers.get(key) ?? []) {
      if (res.writableNeedDrain) res.end();
      else res.write(data);
    }
    return { revision: read(key).revision };
  }
  function clear(source) {
    for (const key of diagrams.keys())
      if (key.startsWith(source + ':')) update(key, null);
  }

  function call(name, body) {
    if (!Object.hasOwn(tools, name)) fail(404, '没有此工具。');
    const input = tools[name].inputSchema.safeParse(body);
    if (!input.success) fail(400, '请检查工具参数和题库来源。');
    const args = input.data;
    if (name === 'get_illustration') return read(keyOf(args.target));
    if (name === 'set_illustration') {
      const key = keyOf(args.target);
      if ((args.revision ?? null) !== read(key).revision)
        fail(409, '图解已变化，请重新读取后再更新。');
      if (args.diagram && args.target !== 'home') {
        const bank = readBank(args.target.source);
        const exists = bank.questionsById
          ? bank.questionsById.has(args.target.questionId)
          : bank.questions.some((q) => q.id === args.target.questionId);
        if (!exists) fail(404, '当前题库中没有该题，请重新选题。');
      }
      return update(key, args.diagram);
    }
    const { questions, questionsById, progress } = readBank(args.source);
    if (name === 'list_questions')
      return list(questions, progress, args, viewers);
    const q = questionsById
      ? questionsById.get(args.questionId)
      : questions.find((item) => item.id === args.questionId);
    if (!q) fail(404, '当前题库中没有该题，请重新选题。');
    return {
      ...summarize(q, progress[q.id]),
      stem: q.stem,
      payload: q.payload,
      correctAnswer: q.correctAnswer,
      explanation: q.explanation,
      attempts: (progress[q.id]?.attempts ?? []).slice(-5).map(evidence),
    };
  }

  return { call, clear, subscribe };
}
