// 「联想模式」的时间窗口过滤 + 缓存键。
//
// 覆盖两个回归点：
//   1. periodFrom / periodTo 真的把不在窗口内的摘要排除掉
//   2. 同一个 query 在「不限 / 只看近期」之间切换时不能命中同一个缓存
//      （0.6.4 开发中真出过：缓存键没带时间参数，切模式拿到上一次的结果）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb } from '../src/db.js';
import { upsertSession } from '../src/policy.js';
import { insertSummary, indexSummaryTerms } from '../src/indexer.js';
import { gate, invalidateRecallCache } from '../src/recall.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'sv-mode-'));
  const db = openDb(join(dir, 't.db'));
  upsertSession(db, { id: 's1', workspace: 'W1' });
  return { db, cleanup: () => { try { db.close(); } catch {} rmSync(dir, { recursive: true, force: true }); } };
}

// 造两条摘要：一条「刚才聊的」，一条「很久以前」的，正文都命中同一个查询。
function seed(db, now) {
  const fresh = insertSummary(db, {
    sessionId: 's1', kind: 'turn', title: '最近的对话',
    body: '关键词索引 刚才聊过的话题 近期内容',
    hash: 'h-fresh',
    periodFrom: now - 2 * HOUR, periodTo: now - 1 * HOUR,
  });
  indexSummaryTerms(db, fresh, '关键词索引 刚才聊过的话题 近期内容');

  const old = insertSummary(db, {
    sessionId: 's1', kind: 'turn', title: '很久以前的对话',
    body: '关键词索引 很久以前聊过的话题 历史内容',
    hash: 'h-old',
    periodFrom: now - 60 * DAY, periodTo: now - 59 * DAY,
  });
  indexSummaryTerms(db, old, '关键词索引 很久以前聊过的话题 历史内容');
  return { fresh, old };
}

test('periodFrom：只看近期，远期那条被排除', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();
  const { fresh, old } = seed(db, now);
  invalidateRecallCache();

  const r = gate(db, '关键词 索引', { limit: 5, threshold: 0.1, periodFrom: now - 2 * DAY });
  const ids = r.hits.map((h) => h.id);
  assert.ok(ids.includes(fresh), '近期那条应该命中');
  assert.ok(!ids.includes(old), '远期那条不该出现在「只看近期」里');
  cleanup();
});

test('periodTo：只看远期，近期那条被排除', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();
  const { fresh, old } = seed(db, now);
  invalidateRecallCache();

  const r = gate(db, '关键词 索引', { limit: 5, threshold: 0.1, periodTo: now - 2 * DAY });
  const ids = r.hits.map((h) => h.id);
  assert.ok(ids.includes(old), '远期那条应该命中');
  assert.ok(!ids.includes(fresh), '近期那条不该出现在「只看远期」里');
  cleanup();
});

test('不传时间窗口 = 两条都可能命中（默认行为不变）', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();
  const { fresh, old } = seed(db, now);
  invalidateRecallCache();

  const r = gate(db, '关键词 索引', { limit: 5, threshold: 0.1 });
  const ids = r.hits.map((h) => h.id);
  assert.ok(ids.includes(fresh) && ids.includes(old), '不限时间时两条都该在候选里');
  cleanup();
});

test('缓存键包含时间窗口：切模式不能复用上一次的结果', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();
  const { fresh, old } = seed(db, now);
  invalidateRecallCache();

  // 先查一次「不限」，把结果放进缓存
  const wide = gate(db, '关键词 索引', { limit: 5, threshold: 0.1 });
  assert.equal(wide.hits.length, 2, '不限时间应该两条都在');

  // 紧接着查「只看近期」——如果不进缓存键，这里会直接返回上面那份结果
  const recent = gate(db, '关键词 索引', { limit: 5, threshold: 0.1, periodFrom: now - 2 * DAY });
  const recentIds = recent.hits.map((h) => h.id);
  assert.deepEqual(recentIds, [fresh], '只看近期必须只剩近期那条（不能被缓存串味）');

  // 再查一次「只看远期」，同样不能拿到前面任一结果
  const past = gate(db, '关键词 索引', { limit: 5, threshold: 0.1, periodTo: now - 2 * DAY });
  const pastIds = past.hits.map((h) => h.id);
  assert.deepEqual(pastIds, [old], '只看远期必须只剩远期那条');
  cleanup();
});

test('缓存键包含加成：开着加成和关着加成不共享结果', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();
  seed(db, now);
  invalidateRecallCache();

  const plain = gate(db, '关键词 索引', { limit: 5, threshold: 0.1 });
  const boosted = gate(db, '关键词 索引', { limit: 5, threshold: 0.1, recentBoost: 0.1, recentBoostMin: 1440 });
  // 直接看诊断里的时间加成：关着时必须是 0，开着时近期那条必须 > 0。
  // 不看 score —— 这种小样本的分数会被 1.0 clamp 住，比不出高低。
  const plainRec = plain.hits.find((h) => h.title === '最近的对话')?.diag?.recency;
  const boostedRec = boosted.hits.find((h) => h.title === '最近的对话')?.diag?.recency;
  assert.equal(plainRec, 0, '没开加成时 recency 必须是 0');
  assert.ok(boostedRec > 0, `开了加成时近期那条 recency 应 > 0（实际 ${boostedRec}）`);
  cleanup();
});
