import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRoadmapStore } from './practice/roadmaps.mjs';
import { createWorkbench } from './index.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-roadmaps-'));
}

async function startServer(dir) {
  const server = await createWorkbench({
    vaultDir: dir,
    configFile: path.join(dir, 'connections.json'),
    practiceStatePath: path.join(dir, 'vault-state.json'),
    mockStatePath: path.join(dir, 'mock-state.json'),
    watchVault: false,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, baseUrl };
}

test('roadmap store handles mock seed, persistence, reset, and vault isolation', (t) => {
  const dir = makeTempDir();
  const mockRoadmapsPath = path.join(dir, 'mock-roadmaps.json');
  const errorLog = t.mock.method(console, 'error', () => {});
  try {
    const store = createRoadmapStore({ vaultDir: dir, mockRoadmapsPath });
    const seeded = store.list('mock');
    assert.equal(seeded.length, 3);
    assert.deepEqual(
      seeded.map((item) => item.id),
      ['linear-algebra', 'calculus', 'probability-statistics'],
    );
    assert.equal(seeded[0].id, 'linear-algebra');
    assert.equal(seeded[0].clusters.length, 4);
    assert.equal(seeded[0].milestones.length, 14);
    assert.equal(seeded[0].edges.length, 18);
    assert.equal(seeded[1].clusters.length, 4);
    assert.equal(seeded[1].milestones.length, 12);
    assert.equal(seeded[2].clusters.length, 4);
    assert.equal(seeded[2].milestones.length, 10);
    assert.ok(seeded[0].edges.some((e) => e.type === 'equivalence'));
    assert.deepEqual(store.list('vault'), []);

    const patched = store.updateMilestone('mock', {
      roadmapId: 'linear-algebra',
      milestoneId: 'matrix-transform',
      status: 'passed',
      note: '已能解释基变换',
    });
    assert.equal(patched.roadmap.milestones[1].status, 'passed');
    assert.equal(patched.roadmap.milestones[1].note, '已能解释基变换');

    const reloaded = createRoadmapStore({ vaultDir: dir, mockRoadmapsPath });
    assert.equal(reloaded.list('mock')[0].milestones[1].status, 'passed');

    const reset = reloaded.resetMock();
    assert.equal(reset[0].milestones[1].status, 'active');
    assert.equal(fs.existsSync(mockRoadmapsPath), false);

    // Corrupt mock file falls back to seed.
    fs.writeFileSync(mockRoadmapsPath, '{bad json', 'utf8');
    const recovered = createRoadmapStore({ vaultDir: dir, mockRoadmapsPath });
    assert.equal(recovered.list('mock')[0].id, 'linear-algebra');

    // Non-array mock file falls back to seed.
    fs.writeFileSync(mockRoadmapsPath, '{}', 'utf8');
    const recoveredObj = createRoadmapStore({
      vaultDir: dir,
      mockRoadmapsPath,
    });
    assert.equal(recoveredObj.list('mock')[0].id, 'linear-algebra');

    // Vault CRUD persists JSON files under roadmaps/ and ignores dotfiles / corrupt entries.
    const created = store.save('vault', {
      title: '操作系统',
      goal: '理解调度与内存',
      skip: ['驱动汇编'],
      sources: ['OSTEP'],
      milestones: [
        {
          id: 'proc',
          title: '进程与线程',
          question: '切换时保存了什么？',
          passCriteria: '能画出状态转换',
          status: 'active',
          dependsOn: [],
          sources: ['OSTEP Ch.4'],
          decks: ['操作系统'],
          knowledgeLinks: ['进程'],
          note: '',
        },
        {
          id: 'vm',
          title: '虚拟内存',
          question: '地址如何翻译？',
          passCriteria: '能手算多级页表',
          status: 'pending',
          dependsOn: ['proc', 'proc'],
          sources: [],
          decks: [],
          knowledgeLinks: [],
          note: '',
        },
      ],
    });
    assert.match(created.roadmap.id, /^rm_/);
    assert.deepEqual(created.roadmap.milestones[1].dependsOn, ['proc']);

    const roadmapsDir = path.join(dir, 'roadmaps');
    fs.writeFileSync(path.join(roadmapsDir, '.hidden.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(roadmapsDir, 'broken.json'), '{', 'utf8');
    assert.equal(store.list('vault').length, 1);

    const vaultPatched = store.updateMilestone('vault', {
      roadmapId: created.roadmap.id,
      milestoneId: 'vm',
      status: 'stuck',
      note: '卡在 TLB 未命中',
    });
    assert.equal(vaultPatched.roadmap.milestones[1].status, 'stuck');
    assert.equal(vaultPatched.roadmap.milestones[1].note, '卡在 TLB 未命中');

    // Updating a corrupt vault roadmap returns 422 cleanly instead of uncaught SyntaxError.
    assert.throws(
      () =>
        store.updateMilestone('vault', {
          roadmapId: 'broken',
          milestoneId: 'vm',
          status: 'passed',
        }),
      { status: 422 },
    );

    const removed = store.remove('vault', created.roadmap.id);
    assert.equal(removed.ok, true);
    assert.equal(store.list('vault').length, 0);
    assert.ok(errorLog.mock.callCount() >= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('roadmap store validates IDs, dependencies, and missing targets', () => {
  const dir = makeTempDir();
  const mockRoadmapsPath = path.join(dir, 'mock-roadmaps.json');
  try {
    const store = createRoadmapStore({ vaultDir: dir, mockRoadmapsPath });
    assert.throws(
      () => store.save('vault', { title: '', milestones: [] }),
      /标题|关口/,
    );
    assert.throws(
      () =>
        store.save('vault', {
          id: '../escape',
          title: '越界',
          milestones: [{ title: 'A' }],
        }),
      /ID/,
    );
    assert.throws(
      () =>
        store.save('vault', {
          title: '非法关口',
          milestones: [{ id: 'bad id!', title: 'A' }],
        }),
      /ID/,
    );
    assert.throws(
      () =>
        store.save('vault', {
          title: '重复关口',
          milestones: [
            { id: 'dup', title: 'A' },
            { id: 'dup', title: 'B' },
          ],
        }),
      /重复/,
    );
    assert.throws(
      () =>
        store.save('vault', {
          title: '自依赖',
          milestones: [{ id: 'a', title: 'A', dependsOn: ['a'] }],
        }),
      /自身/,
    );
    assert.throws(
      () =>
        store.save('vault', {
          title: '缺依赖',
          milestones: [{ id: 'a', title: 'A', dependsOn: ['missing'] }],
        }),
      /不存在/,
    );
    assert.throws(
      () =>
        store.updateMilestone('mock', {
          roadmapId: 'missing',
          milestoneId: 'a',
          status: 'passed',
        }),
      { status: 404 },
    );
    assert.throws(
      () =>
        store.updateMilestone('mock', {
          roadmapId: 'linear-algebra',
          milestoneId: 'missing',
          status: 'passed',
        }),
      { status: 404 },
    );
    assert.throws(
      () =>
        store.updateMilestone('vault', {
          roadmapId: 'missing',
          milestoneId: 'a',
        }),
      { status: 404 },
    );
    assert.throws(
      () => store.updateMilestone('mock', { roadmapId: '../bad' }),
      { status: 400 },
    );
    assert.throws(() => store.remove('mock', '../bad'), { status: 400 });
    assert.throws(() => store.remove('mock', 'missing'), { status: 404 });
    assert.throws(() => store.remove('vault', 'missing'), { status: 404 });
    assert.throws(() => store.remove('vault', '../bad'), { status: 400 });

    // Saving an existing mock roadmap replaces it in place.
    const updated = store.save('mock', {
      id: 'linear-algebra',
      title: '线性代数（修订）',
      milestones: [{ id: 'm1', title: '空间与变换' }],
    });
    assert.equal(updated.roadmaps.length, 3);
    assert.equal(updated.roadmap.title, '线性代数（修订）');

    // Adding another mock roadmap keeps all existing entries and deleting removes one.
    const fourth = store.save('mock', {
      id: 'os-extra',
      title: '操作系统',
      clusters: [
        {
          id: 'proc',
          title: '进程',
          tone: 'amber',
          guide: {
            start: '一个程序跑起来',
            end: '能说明切换保存了什么',
            steps: [
              { label: '看清状态', hint: '就绪与运行', milestoneId: 'o1' },
              { label: '怎么切换', hint: '保存现场' },
            ],
          },
        },
      ],
      milestones: [{ id: 'o1', clusterId: 'proc', title: '进程' }],
    });
    assert.equal(fourth.roadmaps.length, 4);
    assert.equal(fourth.roadmap.clusters[0].guide.steps.length, 2);
    assert.equal(store.remove('mock', 'os-extra').roadmaps.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('roadmap HTTP API enforces origin check and supports full lifecycle', async () => {
  const dir = makeTempDir();
  const { server, baseUrl } = await startServer(dir);
  try {
    // GET mock seed
    const getRes = await fetch(`${baseUrl}/api/practice/roadmaps?source=mock`);
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.roadmaps[0].id, 'linear-algebra');

    // DELETE without Origin is rejected (403)
    const unauthDel = await fetch(
      `${baseUrl}/api/practice/roadmaps?source=mock&id=linear-algebra`,
      { method: 'DELETE' },
    );
    assert.equal(unauthDel.status, 403);

    // PUT new vault roadmap
    const putRes = await fetch(
      `${baseUrl}/api/practice/roadmaps?source=vault`,
      {
        method: 'PUT',
        headers: {
          origin: baseUrl,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          id: 'linear-algebra-vault',
          title: '线性代数',
          goal: '看懂矩阵分解',
          skip: ['克莱姆法则'],
          sources: ['3B1B'],
          milestones: [{ id: 'm1', title: '变换', status: 'active' }],
        }),
      },
    );
    assert.equal(putRes.status, 200);
    const putData = await putRes.json();
    assert.equal(putData.roadmap.id, 'linear-algebra-vault');

    // Invalid PUT returns 400
    const badPut = await fetch(
      `${baseUrl}/api/practice/roadmaps?source=vault`,
      {
        method: 'PUT',
        headers: { origin: baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ title: '缺关口', milestones: [] }),
      },
    );
    assert.equal(badPut.status, 400);

    // PATCH milestone status & note
    const patchRes = await fetch(
      `${baseUrl}/api/practice/roadmaps/milestone?source=vault`,
      {
        method: 'PATCH',
        headers: { origin: baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({
          roadmapId: 'linear-algebra-vault',
          milestoneId: 'm1',
          status: 'passed',
          note: '过关',
        }),
      },
    );
    assert.equal(patchRes.status, 200);
    const patchData = await patchRes.json();
    assert.equal(patchData.roadmap.milestones[0].status, 'passed');

    // PATCH missing milestone returns 404
    const badPatch = await fetch(
      `${baseUrl}/api/practice/roadmaps/milestone?source=vault`,
      {
        method: 'PATCH',
        headers: { origin: baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({
          roadmapId: 'linear-algebra-vault',
          milestoneId: 'none',
          status: 'passed',
        }),
      },
    );
    assert.equal(badPatch.status, 404);

    // DELETE vault roadmap
    const delRes = await fetch(
      `${baseUrl}/api/practice/roadmaps?source=vault&id=linear-algebra-vault`,
      { method: 'DELETE', headers: { origin: baseUrl } },
    );
    assert.equal(delRes.status, 200);

    // DELETE missing returns 404
    const badDel = await fetch(
      `${baseUrl}/api/practice/roadmaps?source=vault&id=linear-algebra-vault`,
      { method: 'DELETE', headers: { origin: baseUrl } },
    );
    assert.equal(badDel.status, 404);

    // Mock reset restores mock roadmaps
    await fetch(`${baseUrl}/api/practice/roadmaps/milestone?source=mock`, {
      method: 'PATCH',
      headers: { origin: baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({
        roadmapId: 'linear-algebra',
        milestoneId: 'matrix-transform',
        status: 'passed',
      }),
    });
    const resetRes = await fetch(`${baseUrl}/api/practice/mock/reset`, {
      method: 'POST',
      headers: { origin: baseUrl, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(resetRes.status, 200);
    const afterReset = await (
      await fetch(`${baseUrl}/api/practice/roadmaps?source=mock`)
    ).json();
    assert.equal(afterReset.roadmaps[0].milestones[1].status, 'active');

    // OPTIONS preflight advertises DELETE
    const optRes = await fetch(`${baseUrl}/api/practice/roadmaps`, {
      method: 'OPTIONS',
      headers: { origin: baseUrl },
    });
    assert.equal(optRes.status, 204);
    assert.match(
      optRes.headers.get('access-control-allow-methods') || '',
      /DELETE/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
