import crypto from 'node:crypto';

export function stableId(sourcePath, keyText, srId) {
  if (srId) return srId;
  return `q_${crypto
    .createHash('sha1')
    .update(`${sourcePath}::${keyText}`)
    .digest('hex')
    .slice(0, 12)}`;
}

export function extractLeadingParentheticalNote(text) {
  const match = text.match(/^([^（(]+?)\s*[（(]([^）)]+)[）)]\s*$/);
  if (!match) return { core: text.trim() };
  return { core: match[1].trim(), note: match[2].trim() };
}

export function extractWikiLinks(text) {
  const links = new Set();
  const re = /(?<!!)\[\[([^\]]+)\]\]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const inner = m[1].split('|')[0].split('#')[0].trim();
    const target = inner.replace(/^knowledge\//, '').replace(/\.md$/, '');
    if (target && !target.startsWith('assets/')) {
      links.add(target);
    }
  }
  return Array.from(links);
}
