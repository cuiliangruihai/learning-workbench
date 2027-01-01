import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function discardUncommittedFile(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Cleanup must not hide the original save error.
  }
}

export function fileRevision(file) {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : null;
}

export function writeRawJsonAtomic(file, json, ensuredDirs, expectedRevision) {
  const dir = path.dirname(file);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    if (!ensuredDirs.has(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      ensuredDirs.add(dir);
    }
    fs.writeFileSync(tmp, json, 'utf8');
    // Progress uses a cached read. Ink files are independent writes.
    const checkRevision = expectedRevision !== undefined;
    const revision = checkRevision ? fileRevision(tmp) : undefined;
    if (checkRevision && expectedRevision !== fileRevision(file)) {
      throw Object.assign(
        new Error('保存期间练习进度已变更，请刷新题库后重试。'),
        { status: 409 },
      );
    }
    fs.renameSync(tmp, file);
    return revision;
  } catch (cause) {
    discardUncommittedFile(tmp);
    if (cause.status === 409) throw cause;
    ensuredDirs.delete(dir);
    throw Object.assign(
      new Error('练习数据保存失败，请检查磁盘空间和目录权限后重试。', {
        cause,
      }),
      { status: 500 },
    );
  }
}
