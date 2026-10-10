import { execFileSync } from 'node:child_process';
const sources = ['server/index.mjs', 'server/connections.mjs', 'server/projects.mjs', 'public/app.js'];
for (const file of sources) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
console.log('JavaScript 语法检查通过。');
