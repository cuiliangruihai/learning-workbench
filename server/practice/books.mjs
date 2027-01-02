import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveFileResponse } from './vault-files.mjs';

const DEFAULT_COVER_CACHE_DIR = path.resolve(
  fileURLToPath(new URL('../../', import.meta.url)),
  'work/book-covers',
);

const DEFAULT_MATH_BOOKS_DIR = '/Users/reha/code/projects/math';
const MATH_BOOKS_PREFIX = 'math-books/';
const EXTRA_BOOKS_PREFIX = 'extra-books/';

function slugifySourceLabel(raw, index) {
  const clean = String(raw || '')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || `dir-${index}`;
}

export function resolveExtraBookSources({
  mathBooksDir = undefined,
  extraBooksDirs = undefined,
} = {}) {
  const sources = [];
  const seenReal = new Set();

  const rawEnv =
    extraBooksDirs !== undefined
      ? extraBooksDirs
      : process.env.WORKBENCH_BOOKS_DIRS;

  if (rawEnv !== undefined && rawEnv !== null) {
    const entries = Array.isArray(rawEnv)
      ? rawEnv
      : String(rawEnv)
          .split(path.delimiter)
          .map((s) => s.trim())
          .filter(Boolean);
    entries.forEach((rawEntry, index) => {
      let label = '';
      let dirPath = rawEntry;
      // Optional `label=path` syntax (avoid splitting Windows drive letters).
      const eqIdx = rawEntry.indexOf('=');
      if (eqIdx > 0 && !rawEntry.slice(0, eqIdx).includes(path.sep)) {
        label = rawEntry.slice(0, eqIdx).trim();
        dirPath = rawEntry.slice(eqIdx + 1).trim();
      }
      if (!dirPath) return;
      let real;
      try {
        real = fs.realpathSync(dirPath);
      } catch {
        return;
      }
      if (seenReal.has(real)) return;
      seenReal.add(real);
      const id = slugifySourceLabel(label || path.basename(real), index);
      const isMathAlias =
        id === 'math-books' || real === DEFAULT_MATH_BOOKS_DIR;
      sources.push({
        id,
        dir: real,
        prefix: isMathAlias ? MATH_BOOKS_PREFIX : `${EXTRA_BOOKS_PREFIX}${id}/`,
        isMathSeries: isMathAlias,
        label: label || path.basename(real),
      });
    });
    return sources;
  }

  const effectiveMathDir =
    mathBooksDir !== undefined
      ? mathBooksDir
      : process.env.WORKBENCH_MATH_BOOKS_DIR !== undefined
        ? process.env.WORKBENCH_MATH_BOOKS_DIR
        : DEFAULT_MATH_BOOKS_DIR;

  if (effectiveMathDir) {
    try {
      const real = fs.realpathSync(effectiveMathDir);
      sources.push({
        id: 'math-books',
        dir: real,
        prefix: MATH_BOOKS_PREFIX,
        isMathSeries: true,
        label: '考研数学你真的掌握了吗',
      });
    } catch {
      // Directory is optional on machines without the external math books folder.
    }
  }
  return sources;
}

const YANZHANG_ORDER = new Map([
  ['线性代数', 0],
  ['一元微积分', 1],
  ['多元微积分', 2],
  ['微分方程与级数', 3],
  ['概率论与数理统计', 4],
]);

const PDFTOPPM_CANDIDATES = [
  '/opt/homebrew/bin/pdftoppm',
  '/usr/local/bin/pdftoppm',
  'pdftoppm',
];

const A4_SPREAD_CROP = { x: 346, y: 256, w: 334, h: 444 };
const COMPACT_SPREAD_CROP = { x: 365, y: 227, w: 343, h: 460 };
const SPREAD_ASPECT = 460 / 343;

const EXACT_TITLES = new Map([
  [
    'all-cs408-questions',
    { title: '408 真题合订本（题目）', kind: 'collection' },
  ],
  ['all-cs408-answers', { title: '408 真题速查答案', kind: 'collection' }],
  [
    'all-cs408-answer-details',
    { title: '408 真题答案详解', kind: 'collection' },
  ],
  ['all-cs408-solutions', { title: '408 真题解析全册', kind: 'collection' }],
  [
    'cs408-practice-workbook-a4-adaptive-20261121-r5',
    { title: '408 真题做题本（A4）', kind: 'collection' },
  ],
  [
    'all-math1-questions-20261108',
    { title: '数一 真题合订本（题目）', kind: 'collection' },
  ],
  [
    'all-math1-answers-20261108',
    { title: '数一 真题速查答案', kind: 'collection' },
  ],
  [
    'all-math1-answer-details-20261108',
    { title: '数一 真题答案详解', kind: 'collection' },
  ],
  [
    'all-math1-solutions-20261108',
    { title: '数一 真题解析全册', kind: 'collection' },
  ],
  [
    'math-answer-sheet-2023',
    { title: '数学答题卡', year: '2023', kind: 'collection' },
  ],
  [
    'math-answer-sheet-collection',
    { title: '数学答题卡合集', kind: 'collection' },
  ],
  [
    'math1-practice-workbook-a4-adaptive-20261121-r5',
    { title: '数一 真题做题本（A4）', kind: 'collection' },
  ],
  [
    'CMC初赛真题合集_第10-17届',
    { title: 'CMC 初赛真题合集（10–17届）', kind: 'collection' },
  ],
  [
    '2027年考研408计算机学科专业基础考试大纲（第三方重排版）',
    { title: '考研 408 考试大纲', year: '2027', kind: 'outline' },
  ],
  [
    '2027年考研数学一考试大纲（第三方重排版）',
    { title: '考研数学一考试大纲', year: '2027', kind: 'outline' },
  ],
  [
    '2027李永乐考研数学复习全书基础篇_线性代数基础_学习册',
    { title: '李永乐 线代基础 学习册', year: '2027', kind: 'book' },
  ],
  [
    '2027李永乐考研数学复习全书基础篇_线性代数基础_严选题练习册',
    { title: '李永乐 线代基础 严选题', year: '2027', kind: 'book' },
  ],
  [
    '2024考研数学李永乐线代辅导讲义_严选题',
    { title: '李永乐 线代讲义严选题', year: '2024', kind: 'book' },
  ],
  [
    '2023李永乐《线性代数辅导讲义》',
    { title: '李永乐 线性代数辅导讲义', year: '2023', kind: 'book' },
  ],
  [
    '2024余丙森考研数学概率论与数理统计辅导讲义',
    { title: '余丙森 概率论辅导讲义', year: '2024', kind: 'book' },
  ],
  [
    '2025考研数学张宇基础30讲_概率论与数理统计分册',
    { title: '张宇 基础30讲 概率论', year: '2025', kind: 'book' },
  ],
  [
    '2026张宇考研数学基础30讲_高等数学分册',
    { title: '张宇 基础30讲 高数', year: '2026', kind: 'book' },
  ],
  [
    '2026数学基础过关660题_概率论与数理统计_数学一',
    { title: '660题 概率论（数一）', year: '2026', kind: 'book' },
  ],
  [
    '2026武忠祥高等数学基础篇_含目录',
    { title: '武忠祥 高数基础篇', year: '2026', kind: 'book' },
  ],
  [
    '2025李艳芳《900题》试题册_数一_OCR',
    { title: '李艳芳 900题（试题）', year: '2025', kind: 'book' },
  ],
  [
    '2026李林考研数学精讲精练880题_数学一_试题分册',
    { title: '李林 880题（试题）', year: '2026', kind: 'book' },
  ],
  [
    '2022李林数学精讲精练880题_解析分册_数学一',
    { title: '李林 880题（解析）', year: '2022', kind: 'book' },
  ],
  [
    '2026张宇1000题_数学一_解析分册',
    { title: '张宇 1000题（解析）', year: '2026', kind: 'book' },
  ],
  [
    '2027张宇考研数学1000题_数学一_试题册',
    { title: '张宇 1000题（试题）', year: '2027', kind: 'book' },
  ],
  [
    '2027张宇《高数18讲》强化',
    { title: '张宇 高数18讲（强化）', year: '2027', kind: 'book' },
  ],
  [
    '2027张宇《线代9讲》强化',
    { title: '张宇 线代9讲（强化）', year: '2027', kind: 'book' },
  ],
  [
    '2027张宇《概率论与数理统计9讲》强化',
    { title: '张宇 概率9讲（强化）', year: '2027', kind: 'book' },
  ],
  [
    '2023数学基础过关660题习题册_数学一',
    { title: '660题（习题册）', year: '2023', kind: 'book' },
  ],
  [
    '2023数学基础过关660题答案册_数学一',
    { title: '660题（答案册）', year: '2023', kind: 'book' },
  ],
  [
    '2024汤家凤接力经典1800题_题目分册_数学一',
    { title: '汤家凤 1800题（题目）', year: '2024', kind: 'book' },
  ],
  [
    '2024汤家凤数学接力题典1800题_解答册_数学一',
    { title: '汤家凤 1800题（解答）', year: '2024', kind: 'book' },
  ],
  [
    '2023李正元数学复习全书_数学一',
    { title: '李正元 复习全书', year: '2023', kind: 'book' },
  ],
  [
    '2023李正元复习全书习题全解_数学一',
    { title: '李正元 复习全书习题解', year: '2023', kind: 'book' },
  ],
  [
    '2023考研数学复习全书_基础篇',
    { title: '考研数学 复习全书基础篇', year: '2023', kind: 'book' },
  ],
  [
    '2023武忠祥《学霸严选题》',
    { title: '武忠祥 学霸严选题', year: '2023', kind: 'book' },
  ],
  [
    '2027王道《数据结构》考研复习指导',
    { title: '王道 数据结构', year: '2027', kind: 'book' },
  ],
  [
    '2027王道《计算机组成原理》考研复习指导',
    { title: '王道 计算机组成原理', year: '2027', kind: 'book' },
  ],
  [
    '2027王道《操作系统》考研复习指导',
    { title: '王道 操作系统', year: '2027', kind: 'book' },
  ],
  [
    '2027王道《计算机网络》考研复习指导',
    { title: '王道 计算机网络', year: '2027', kind: 'book' },
  ],
  [
    '深入理解计算机系统_CSAPP_原书第3版_可编辑',
    { title: '深入理解计算机系统（CSAPP）', year: '第3版', kind: 'book' },
  ],
  [
    '计算机组成与设计_硬件软件接口_MIPS版_原书第6版',
    { title: '计算机组成与设计（MIPS）', year: '第6版', kind: 'book' },
  ],
  [
    '谢希仁_计算机网络_第8版',
    { title: '谢希仁 计算机网络', year: '第8版', kind: 'book' },
  ],
  [
    '袁春风_计算机组成与系统结构_第3版',
    { title: '袁春风 组成与系统结构', year: '第3版', kind: 'book' },
  ],
]);

function shortCategory(folder) {
  const top = folder ? folder.split('/')[0] : '';
  if (top.includes('数学一')) return '数学一';
  if (top.includes('408')) return '408';
  if (top.includes('大纲')) return '大纲';
  if (top.includes('CMC') || top.includes('竞赛')) return '竞赛';
  return top || '其他';
}

function inferKind(folder) {
  if (!folder) return 'book';
  if (folder === '考研大纲') return 'outline';
  if (folder.includes('04_辅导讲义与习题集')) return 'book';
  if (folder.includes('01_历年真题合订本') || folder.includes('合订本')) {
    return 'collection';
  }
  return 'paper';
}

function cleanFolderLabel(folder) {
  if (!folder) return '';
  return folder
    .replace(/^考研数学一_301\/?/, '')
    .replace(/^考研408_计算机学科专业基础\/?/, '')
    .replace(/^CMC大学生数学竞赛_非数学类\/?/, '')
    .replace(/\b0\d_/g, '')
    .replace(/\/$/, '')
    .trim();
}

function formatBookDisplay(rawTitle, folder) {
  const exact = EXACT_TITLES.get(rawTitle);
  const category = shortCategory(folder);
  const kind = exact?.kind ?? inferKind(folder);
  if (exact) {
    return {
      title: exact.title,
      year: exact.year ?? '',
      category,
      kind,
      group: cleanFolderLabel(folder),
    };
  }

  let title = rawTitle;
  let year = '';
  const yearMatch = /^(20\d{2})\s*/.exec(title);
  if (yearMatch && kind === 'book') {
    year = yearMatch[1];
    title = title.slice(yearMatch[0].length);
  }
  title = title
    .replace(/（第三方重排版）/g, '')
    .replace(/_?(?:可编辑|OCR|含目录)/gi, '')
    .replace(/考研复习指导/g, '')
    .replace(/[《》]/g, ' ')
    .replace(/_/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    title: title || rawTitle,
    year,
    category,
    kind,
    group: cleanFolderLabel(folder),
  };
}

export function listVaultBooks(vaultDir, options = {}) {
  const books = [];
  const extraSources = resolveExtraBookSources(options);

  for (const src of extraSources) {
    const walkExtra = (dir) => {
      let dirReal;
      try {
        dirReal = fs.realpathSync(dir);
      } catch {
        return;
      }
      const relDir = path.relative(src.dir, dirReal);
      if (relDir.startsWith('..') || path.isAbsolute(relDir)) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.name || entry.name.startsWith('.')) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!src.isMathSeries) walkExtra(fullPath);
          continue;
        }
        if (
          !entry.isFile() ||
          path.extname(entry.name).toLowerCase() !== '.pdf'
        ) {
          continue;
        }
        let stat;
        try {
          stat = fs.lstatSync(fullPath);
          if (!stat.isFile()) continue;
        } catch {
          continue;
        }
        const relFromSrc = path.relative(src.dir, fullPath).replace(/\\/g, '/');
        const rawTitle = entry.name.replace(/\.pdf$/i, '');
        if (src.isMathSeries) {
          books.push({
            path: `${src.prefix}${relFromSrc}`,
            title: `研掌 ${rawTitle}`,
            rawTitle: `考研数学你真的掌握了吗？${rawTitle}`,
            year: '研掌',
            folder: '考研数学你真的掌握了吗',
            category: '数学一',
            kind: 'book',
            size: stat.size,
            mtimeMs: Math.trunc(stat.mtimeMs),
          });
        } else {
          const slash = relFromSrc.lastIndexOf('/');
          const subFolder = slash >= 0 ? relFromSrc.slice(0, slash) : '';
          const folder = subFolder ? `${src.label}/${subFolder}` : src.label;
          const display = formatBookDisplay(rawTitle, folder);
          books.push({
            path: `${src.prefix}${relFromSrc}`,
            title: display.title,
            rawTitle,
            year: display.year,
            folder: display.group || src.label,
            category: display.category,
            kind: display.kind,
            size: stat.size,
            mtimeMs: Math.trunc(stat.mtimeMs),
          });
        }
      }
    };
    walkExtra(src.dir);
  }

  const bookRoot = path.join(vaultDir, 'book');
  let rootReal;
  try {
    rootReal = fs.realpathSync(bookRoot);
  } catch {
    rootReal = null;
  }

  const walk = (dir) => {
    let dirReal;
    try {
      dirReal = fs.realpathSync(dir);
    } catch {
      return;
    }
    const relDir = path.relative(rootReal, dirReal);
    if (relDir.startsWith('..') || path.isAbsolute(relDir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (
        !entry.isFile() ||
        path.extname(entry.name).toLowerCase() !== '.pdf'
      ) {
        continue;
      }
      let stat;
      try {
        // Parent dirReal is verified inside rootReal and lstatSync rejects symlinks.
        stat = fs.lstatSync(fullPath);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }
      const relFromVault = path
        .relative(vaultDir, fullPath)
        .replace(/\\/g, '/');
      const relFromBook = path.relative(bookRoot, fullPath).replace(/\\/g, '/');
      const slash = relFromBook.lastIndexOf('/');
      const folder = slash >= 0 ? relFromBook.slice(0, slash) : '';
      const rawTitle = entry.name.replace(/\.pdf$/i, '');
      const display = formatBookDisplay(rawTitle, folder);
      books.push({
        path: relFromVault,
        title: display.title,
        rawTitle,
        year: display.year,
        folder: display.group,
        category: display.category,
        kind: display.kind,
        size: stat.size,
        mtimeMs: Math.trunc(stat.mtimeMs),
      });
    }
  };

  if (rootReal) walk(bookRoot);
  const yearNum = (y) => (/^20\d{2}$/.test(y) ? Number(y) : 0);
  const seriesOrder = (b) =>
    b.year === '研掌'
      ? (YANZHANG_ORDER.get(b.title.replace(/^研掌\s+/, '')) ?? 99)
      : 100;
  const kindOrder = { book: 0, outline: 1, collection: 2, paper: 3 };
  books.sort(
    (a, b) =>
      (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) ||
      a.category.localeCompare(b.category, 'zh-CN') ||
      seriesOrder(a) - seriesOrder(b) ||
      yearNum(b.year) - yearNum(a.year) ||
      a.title.localeCompare(b.title, 'zh-CN', { numeric: true }),
  );
  return { books };
}

function resolveBookPdf(vaultDir, rawRelPath, options = {}) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(rawRelPath ?? '')).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.includes('\0') ||
    !decoded.toLowerCase().endsWith('.pdf')
  ) {
    return null;
  }

  const extraSources = resolveExtraBookSources(options);
  for (const src of extraSources) {
    if (!decoded.startsWith(src.prefix)) continue;
    const subPath = decoded.slice(src.prefix.length);
    if (!subPath || subPath.includes('\\')) return null;
    if (src.isMathSeries && subPath.includes('/')) return null;
    const resolved = path.resolve(src.dir, subPath);
    let real;
    let stat;
    try {
      real = fs.realpathSync(resolved);
      const rel = path.relative(src.dir, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      stat = fs.statSync(real);
      if (!stat.isFile()) return null;
    } catch {
      return null;
    }
    return {
      filePath: real,
      relPath: decoded,
      size: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs),
      frontSpreadCrop: src.isMathSeries,
    };
  }
  if (
    decoded.startsWith(MATH_BOOKS_PREFIX) ||
    decoded.startsWith(EXTRA_BOOKS_PREFIX)
  ) {
    return null;
  }

  const bookRoot = path.join(vaultDir, 'book');
  let rootReal;
  try {
    rootReal = fs.realpathSync(bookRoot);
  } catch {
    return null;
  }
  const resolved = path.resolve(vaultDir, decoded);
  let real;
  let stat;
  try {
    real = fs.realpathSync(resolved);
    const relToBook = path.relative(rootReal, real);
    if (relToBook.startsWith('..') || path.isAbsolute(relToBook)) return null;
    stat = fs.statSync(real);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }
  return {
    filePath: real,
    relPath: decoded,
    size: stat.size,
    mtimeMs: Math.trunc(stat.mtimeMs),
    frontSpreadCrop: false,
  };
}

export function serveBookFile(res, vaultDir, rawRelPath, opts) {
  const book = resolveBookPdf(vaultDir, rawRelPath, opts);
  if (!book) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Book not found');
    return;
  }
  serveFileResponse(res, book);
}

let cachedPdftoppm;
function findPdftoppm() {
  if (cachedPdftoppm !== undefined) return cachedPdftoppm;
  for (const bin of PDFTOPPM_CANDIDATES) {
    if (bin.startsWith('/')) {
      if (fs.existsSync(bin)) {
        cachedPdftoppm = bin;
        return bin;
      }
    } else {
      cachedPdftoppm = bin;
      return bin;
    }
  }
  cachedPdftoppm = null;
  return null;
}

function parsePpm(buf) {
  let i = 0;
  const tokens = [];
  while (tokens.length < 4 && i < buf.length) {
    const ch = buf[i];
    if (ch === 35) {
      while (i < buf.length && buf[i] !== 10) i += 1;
    } else if (ch <= 32) {
      i += 1;
    } else {
      const start = i;
      while (i < buf.length && buf[i] > 32 && buf[i] !== 35) i += 1;
      tokens.push(buf.toString('ascii', start, i));
    }
  }
  if (tokens.length < 4 || tokens[0] !== 'P6') return null;
  const w = Number(tokens[1]);
  const h = Number(tokens[2]);
  const maxVal = Number(tokens[3]);
  if (!Number.isInteger(w) || !Number.isInteger(h) || maxVal !== 255) {
    return null;
  }
  const dataOffset = i + 1;
  if (dataOffset + w * h * 3 > buf.length) return null;
  return { w, h, data: buf.subarray(dataOffset) };
}

function detectSpreadCrop(ppm) {
  const { w, h, data } = ppm;
  const base = h / w < 1.38 ? COMPACT_SPREAD_CROP : A4_SPREAD_CROP;
  const sampleX = Math.max(0, w - 50);
  let topY = -1;
  for (let y = 0; y < Math.floor(h * 0.5); y += 1) {
    const idx = (y * w + sampleX) * 3;
    if (data[idx + 2] - data[idx] > 30) {
      topY = y;
      break;
    }
  }
  if (topY < 0) return base;

  let cropX = base.x;
  const spineEndY = Math.min(h, topY + 300);
  const scanStartX = Math.max(0, base.x - 3);
  const scanEndX = Math.min(w - 1, base.x + 9);
  for (let x = scanStartX; x <= scanEndX; x += 1) {
    let bright = 0;
    for (let y = topY + 12; y < spineEndY; y += 1) {
      const idx = (y * w + x) * 3;
      if (data[idx] + data[idx + 1] + data[idx + 2] > 500) bright += 1;
    }
    if (bright > 35) cropX = x + 1;
  }

  const cropW = w - cropX;
  const cropH = Math.min(h - topY, Math.round(cropW * SPREAD_ASPECT));
  return { x: cropX, y: topY, w: cropW, h: cropH };
}

function resolveSpreadCrop(pdftoppm, pdfPath, tmpBase) {
  const ppmBase = `${tmpBase}.probe`;
  const ppmPath = `${ppmBase}.ppm`;
  return new Promise((resolve) => {
    execFile(
      pdftoppm,
      [
        '-f',
        '1',
        '-l',
        '1',
        '-scale-to',
        '960',
        '-singlefile',
        pdfPath,
        ppmBase,
      ],
      { timeout: 15_000 },
      (err) => {
        if (err) {
          fs.rmSync(ppmPath, { force: true });
          resolve(A4_SPREAD_CROP);
          return;
        }
        try {
          const ppm = parsePpm(fs.readFileSync(ppmPath));
          resolve(ppm ? detectSpreadCrop(ppm) : A4_SPREAD_CROP);
        } catch {
          resolve(A4_SPREAD_CROP);
        } finally {
          fs.rmSync(ppmPath, { force: true });
        }
      },
    );
  });
}

const MAX_CONCURRENT_RENDERS = 4;
let activeRenders = 0;
const renderWaiters = [];
const inFlightCovers = new Map();

function runWithLimit(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeRenders += 1;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activeRenders -= 1;
          const next = renderWaiters.shift();
          if (next) next();
        });
    };
    if (activeRenders < MAX_CONCURRENT_RENDERS) start();
    else renderWaiters.push(start);
  });
}

async function renderCoverJpeg(pdftoppm, pdfPath, cachePath, frontSpreadCrop) {
  const dir = path.dirname(cachePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpBase = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  const tmpOut = `${tmpBase}.jpg`;
  const crop = frontSpreadCrop
    ? await resolveSpreadCrop(pdftoppm, pdfPath, tmpBase)
    : null;
  const args = crop
    ? [
        '-f',
        '1',
        '-l',
        '1',
        '-scale-to',
        '960',
        '-x',
        String(crop.x),
        '-y',
        String(crop.y),
        '-W',
        String(crop.w),
        '-H',
        String(crop.h),
        '-jpeg',
        '-jpegopt',
        'quality=85',
        '-singlefile',
        pdfPath,
        tmpBase,
      ]
    : [
        '-f',
        '1',
        '-l',
        '1',
        '-scale-to',
        '480',
        '-jpeg',
        '-jpegopt',
        'quality=82',
        '-singlefile',
        pdfPath,
        tmpBase,
      ];
  return new Promise((resolve, reject) => {
    execFile(pdftoppm, args, { timeout: 15_000 }, (err) => {
      if (err) {
        fs.rmSync(tmpOut, { force: true });
        reject(err);
        return;
      }
      try {
        fs.renameSync(tmpOut, cachePath);
        resolve(cachePath);
      } catch (renameErr) {
        fs.rmSync(tmpOut, { force: true });
        reject(renameErr);
      }
    });
  });
}

export async function serveBookCover(
  res,
  vaultDir,
  rawRelPath,
  cacheDir = DEFAULT_COVER_CACHE_DIR,
) {
  const book = resolveBookPdf(vaultDir, rawRelPath);
  if (!book) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Cover not found');
    return;
  }

  const key = crypto
    .createHash('sha256')
    .update(
      `${book.relPath}|${book.size}|${book.mtimeMs}|${book.frontSpreadCrop ? 'spread-v5' : 'full'}`,
    )
    .digest('hex')
    .slice(0, 24);
  const cachePath = path.join(cacheDir, `${key}.jpg`);

  if (!fs.existsSync(cachePath)) {
    const pdftoppm = findPdftoppm();
    if (!pdftoppm) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Cover renderer unavailable');
      return;
    }
    let job = inFlightCovers.get(key);
    if (!job) {
      job = runWithLimit(() =>
        renderCoverJpeg(
          pdftoppm,
          book.filePath,
          cachePath,
          book.frontSpreadCrop,
        ),
      ).finally(() => {
        inFlightCovers.delete(key);
      });
      inFlightCovers.set(key, job);
    }
    try {
      await job;
    } catch {
      if (!res.headersSent) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Cover render failed');
      }
      return;
    }
  }

  try {
    const data = fs.readFileSync(cachePath);
    res.writeHead(200, {
      'content-type': 'image/jpeg',
      'content-length': data.length,
      'cache-control': 'public, max-age=86400, immutable',
    });
    res.end(data);
  } catch {
    if (!res.headersSent) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Cover not found');
    }
  }
}

function sanitizeProgressEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const page = Number(raw.page);
  if (!Number.isInteger(page) || page < 1 || page > 100000) return null;
  const ratioRaw = Number(raw.offsetRatio);
  const offsetRatio = Number.isFinite(ratioRaw)
    ? Math.max(0, Math.min(1, Math.round(ratioRaw * 10000) / 10000))
    : 0;
  const numPagesRaw = Number(raw.numPages);
  const numPages =
    Number.isInteger(numPagesRaw) &&
    numPagesRaw >= page &&
    numPagesRaw <= 100000
      ? numPagesRaw
      : undefined;
  const updatedRaw = Number(raw.updatedAt);
  const updatedAt =
    Number.isFinite(updatedRaw) && updatedRaw > 0
      ? Math.trunc(updatedRaw)
      : Date.now();
  return numPages === undefined
    ? { page, offsetRatio, updatedAt }
    : { page, offsetRatio, numPages, updatedAt };
}

export function readBookProgress(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { progress: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const rawMap =
      parsed &&
      typeof parsed === 'object' &&
      parsed.progress &&
      typeof parsed.progress === 'object'
        ? parsed.progress
        : {};
    const progress = {};
    for (const [key, value] of Object.entries(rawMap)) {
      if (!key || key.length > 512) continue;
      const entry = sanitizeProgressEntry(value);
      if (entry) progress[key] = entry;
    }
    return { progress };
  } catch {
    return { progress: {} };
  }
}

export function saveBookProgress(filePath, body) {
  const bookPath = typeof body?.path === 'string' ? body.path.trim() : '';
  if (!bookPath || bookPath.length > 512 || bookPath.startsWith('local:')) {
    return { ok: false, error: '无效的书籍标识' };
  }
  const entry = sanitizeProgressEntry(body);
  if (!entry) {
    return { ok: false, error: '无效的阅读页码' };
  }
  const { progress } = readBookProgress(filePath);
  const prev = progress[bookPath];
  if (!prev || entry.updatedAt >= prev.updatedAt) {
    progress[bookPath] = entry;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ progress }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }
  return { ok: true, entry: progress[bookPath] };
}
