import { mediaType } from './media-type.mjs';
import { localUrl } from './connections.mjs';

const TITLES = {
  english: /词汇内化|英语学习工作台/,
  math: /纸上.*数学作答/,
  computer: /软件开发基础课/,
};

async function readLocal(url, { timeout = 4000, maxBytes = 512_000 } = {}) {
  localUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'manual',
      headers: { accept: 'text/html, application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        response.status >= 300 && response.status < 400
          ? '网址发生重定向，请登记跳转后的本机地址。'
          : `服务返回 HTTP ${response.status}。`,
      );
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) {
        controller.abort();
        throw new Error('服务响应超过大小限制。');
      }
      chunks.push(chunk);
    }
    return {
      body: Buffer.concat(chunks).toString('utf8'),
      type: mediaType(response.headers.get('content-type')),
    };
  } finally {
    clearTimeout(timer);
  }
}

function requestMessage(error) {
  if (error.name === 'AbortError') return '连接超时，请确认项目正在运行。';
  if (error.message === 'fetch failed')
    return '无法连接，请先启动项目，或核对当前网址。';
  return error.message;
}

export async function probeProject(id, url) {
  if (!url)
    return { status: 'unconfigured', message: '填写项目运行网址后即可连接。' };
  try {
    const { body, type } = await readLocal(url);
    const title =
      body
        .match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
        .replace(/\s+/g, ' ')
        .trim() || '';
    if (type !== 'text/html' || !TITLES[id].test(title)) {
      const other = Object.entries(TITLES).find(
        ([key, pattern]) => key !== id && pattern.test(title),
      );
      return {
        status: 'mismatch',
        detectedTitle: title.slice(0, 120),
        message: other
          ? '这个网址正在运行另一个学习项目，请更新地址。'
          : '网址可访问，但未识别到此项目，请核对地址。',
      };
    }
    return {
      status: 'available',
      message: '项目正在运行。',
      detectedTitle: title,
    };
  } catch (error) {
    return { status: 'offline', message: requestMessage(error) };
  }
}

export function normalizeToday(value) {
  const integer = (number) => Number.isSafeInteger(number) && number >= 0;
  const units = value?.plan_progress?.today_items;
  if (
    !value ||
    ![
      'review_count',
      'new_item_count',
      'review_item_count',
      'overdue_review_count',
    ].every((key) => integer(value[key])) ||
    !units ||
    !integer(units.completed) ||
    !integer(units.total) ||
    units.completed > units.total
  ) {
    throw new Error('英语接口返回的数据格式不匹配，请核对 API 服务地址。');
  }
  return {
    skills: [
      ['reading', '阅读'],
      ['listening', '听力'],
      ['speaking', '口语'],
      ['spelling', '拼写'],
      ['usage', '使用'],
      ['course', '课程卡'],
    ].flatMap(([key, label]) => {
      const count =
        key === 'course'
          ? value.course_tasks?.pending_card_count
          : value.skill_counts?.[key];
      return integer(count) && count > 0 ? [{ key, label, count }] : [];
    }),
    pending: value.review_count,
    newCount: value.new_item_count,
    reviewCount: value.review_item_count,
    overdue: value.overdue_review_count,
    completed: units.completed,
    total: units.total,
    percent: units.total
      ? Math.round((units.completed / units.total) * 100)
      : 0,
    nextAction:
      value.review_count > 0
        ? '继续今日练习'
        : units.total > 0 && units.completed === units.total
          ? '查看今日成果'
          : '安排学习计划',
  };
}

export async function englishToday(apiUrl) {
  if (!apiUrl)
    return {
      status: 'unconfigured',
      message: '填写英语 API 服务地址以读取今日任务。',
      data: null,
    };
  try {
    localUrl(apiUrl, { api: true });
    const url = new URL('api/practice/today?include_tasks=false', apiUrl);
    const { body, type } = await readLocal(url.href, {
      timeout: 15_000,
      maxBytes: 256_000,
    });
    if (type !== 'application/json')
      throw new Error('此地址没有返回英语任务数据，请核对 API 服务地址。');
    let value;
    try {
      value = JSON.parse(body);
    } catch {
      throw new Error('英语接口未返回有效数据。');
    }
    return {
      status: 'available',
      message: '今日任务已同步。',
      data: normalizeToday(value),
    };
  } catch (error) {
    return {
      status: 'unavailable',
      message: requestMessage(error),
      data: null,
    };
  }
}

export async function projectState(id, connection) {
  const [availability, today] = await Promise.all([
    probeProject(id, connection.url),
    id === 'english' ? englishToday(connection.apiUrl) : Promise.resolve(null),
  ]);
  return {
    id,
    url: connection.url,
    availability,
    today,
    checkedAt: new Date().toISOString(),
  };
}
