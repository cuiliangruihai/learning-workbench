import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const PROJECT_IDS = ['english', 'math', 'computer'];
export const DEFAULT_CONFIG = {
  version: 1,
  projects: {
    english: {
      url: 'http://127.0.0.1:5173/',
      apiUrl: 'http://127.0.0.1:5174/',
    },
    math: { url: '' },
    computer: { url: '' },
  },
};

const MAX_URL_LENGTH = 2048;

export function localUrl(input, { api = false } = {}) {
  if (typeof input !== 'string' || input.length > MAX_URL_LENGTH)
    throw new Error('请输入有效的本机网址。');
  if (!input.trim()) return '';
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error('网址须以 http:// 或 https:// 开头。');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error('仅支持 localhost、127.0.0.1 或 [::1] 的本机网址。');
  }
  if (api && (url.pathname !== '/' || url.search || url.hash)) {
    throw new Error('API 服务地址只需主机和端口，例如 http://127.0.0.1:5174。');
  }
  // The persisted URL must still pass validation after percent-encoding.
  if (url.href.length > MAX_URL_LENGTH)
    throw new Error('网址编码后过长，请缩短路径或查询参数。');
  return url.href;
}

export function validateConfig(input) {
  if (
    !input ||
    input.version !== 1 ||
    !input.projects ||
    Object.keys(input).some((key) => !['version', 'projects'].includes(key)) ||
    Object.keys(input.projects).length !== PROJECT_IDS.length ||
    Object.keys(input.projects).some((key) => !PROJECT_IDS.includes(key))
  ) {
    throw new Error('连接配置须包含英语、数学和计算机三个项目。');
  }
  const projects = {};
  for (const id of PROJECT_IDS) {
    const value = input.projects[id];
    const allowed = id === 'english' ? ['url', 'apiUrl'] : ['url'];
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).some((key) => !allowed.includes(key))
    ) {
      throw new Error('项目连接配置无效。');
    }
    projects[id] = { url: localUrl(value.url) };
    if (id === 'english')
      projects[id].apiUrl = localUrl(value.apiUrl, { api: true });
  }
  return { version: 1, projects };
}

export async function connectionStore(file) {
  let config;
  try {
    config = validateConfig(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT')
      throw new Error(`连接配置无法读取，请检查 ${file}：${error.message}`, {
        cause: error,
      });
    config = structuredClone(DEFAULT_CONFIG);
  }
  let queue = Promise.resolve();
  return {
    read: () => structuredClone(config),
    save(input) {
      const next = validateConfig(input);
      const operation = queue.then(async () => {
        await mkdir(dirname(file), { recursive: true });
        const temporary = `${file}.tmp`;
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
          mode: 0o600,
        });
        await rename(temporary, file);
        config = next;
        return structuredClone(config);
      });
      queue = operation.catch(() => {});
      return operation;
    },
  };
}
