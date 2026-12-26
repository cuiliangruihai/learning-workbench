import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { readConfig, saveConfig, startWorkbench } from './testing/http.mjs';

const edit = fc.record({
  project: fc.constantFrom('math', 'english', 'computer'),
  host: fc.constantFrom('localhost', '127.0.0.1', '[::1]'),
  character: fc.constantFrom('课', 'a', '📘'),
  length: fc.integer({ min: 0, max: 350 }),
});

async function checkSequence(edits) {
  const { base, restart, close } = await startWorkbench();
  try {
    const expected = await readConfig(base);
    for (const { project, host, character, length } of edits) {
      const path = character.repeat(length);
      const root = 'http://' + host + ':4321/';
      const input = structuredClone(expected);
      input.projects[project].url = root + path;
      const result = await saveConfig(base, input);
      const encoded = root + encodeURIComponent(path);
      if (encoded.length > 2048) {
        assert.equal(result.status, 400);
        assert.ok((await result.json()).error);
      } else {
        expected.projects[project].url = encoded;
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), expected);
      }
      assert.deepEqual(await readConfig(base), expected);
    }
    assert.deepEqual(await readConfig(await restart()), expected);
  } finally {
    await close();
  }
}

test('连接设置经过连续编辑和重启，始终等于最后一次成功保存的配置', async () => {
  const seed = Number(process.env.FC_SEED ?? 42);
  const numRuns = Number(process.env.FC_RUNS ?? 24);
  assert.ok(Number.isSafeInteger(seed), 'FC_SEED 须为整数');
  assert.ok(Number.isSafeInteger(numRuns) && numRuns > 0, 'FC_RUNS 须为正整数');
  await fc.assert(
    fc.asyncProperty(
      fc.array(edit, { minLength: 1, maxLength: 5 }),
      checkSequence,
    ),
    { seed, numRuns, path: process.env.FC_PATH ?? '' },
  );
});
