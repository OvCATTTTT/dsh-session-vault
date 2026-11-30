// 「没有答案的摘要」降权（userOnlyFactor）。
//
// 这是 0.7.2 的核心修复：body 里一条 [助手] 回答都没有的摘要，会逐字包含
// 历史上的用户提问 —— 任何旧 query 去查都会命中、分数还能打满，但里面没有答案。
// 实测它们吃掉 20 条真实提问里 18 条的 top1，把 top1 相关率压到 5%。
//
// 真实基准在 scripts/eval-recall-v2.mjs（需要真实库，跑不了 CI），
// 这里用构造数据做可移植的回归：同内容的两条摘要，有助手回答的那条必须排前面。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb } from '../src/db.js';
import { upsertSession } from '../src/policy.js';
import { insertSummary, indexSummaryTerms } from '../src/indexer.js';
import { gate, invalidateRecallCache, userOnlyFactor } from '../src/recall.js';

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'sv-dump-'));
  const db = openDb(join(dir, 't.db'));
  upsertSession(db, { id: 's1', workspace: 'W1' });
  return { db, cleanup: () => { try { db.close(); } catch {} rmSync(dir, { recursive: true, force: true }); } };
}

// ── 纯函数：判定规则 ───────────────────────────────────────────────────────
test('userOnlyFactor：没有助手回答就降权', () => {
  assert.equal(userOnlyFactor(17, 0, 0.3), 0.3, '多轮追问堆（用户17 助手0）要降权');
  assert.equal(userOnlyFactor(1, 0, 0.3), 0.3, '长用户消息 + 0 条回答（压缩摘要）也要降权');
  assert.equal(userOnlyFactor(1, 1, 0.3), 1, '正常一轮问答不降权');
  assert.equal(userOnlyFactor(3, 2, 0.3), 1, '有助手回答就不降权');
});

test('userOnlyFactor：完全没有标签的摘要不降权（无从判断）', () => {
  // 纯文本摘要既没有 [用户] 也没有 [助手]，不能当成「没有答案」
  assert.equal(userOnlyFactor(0, 0, 0.3), 1, '无标签的纯文本摘要必须保持原样');
  // 光有助手、没有用户的也正常
  assert.equal(userOnlyFactor(0, 3, 0.3), 1);
});

test('userOnlyFactor：penalty=1 或非法值等于关闭', () => {
  assert.equal(userOnlyFactor(17, 0, 1), 1, '1 = 关闭');
  assert.equal(userOnlyFactor(17, 0, 0), 1, '0 视为关闭');
  assert.equal(userOnlyFactor(17, 0, 1.5), 1, '大于 1 视为关闭');
  assert.equal(userOnlyFactor(17, 0, undefined), 1, '未设置视为关闭');
  assert.equal(userOnlyFactor(17, 0, NaN), 1, 'NaN 视为关闭');
});

// ── 端到端：降权真的把「无答案」那条压下去 ────────────────────────────────
test('降权后：同样命中关键词，有助手回答的那条排在前面', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();

  // 无答案：堆了 5 条用户发言
  const dumpBody = [
    '[用户] 关键词索引怎么做 缓存怎么加',
    '[用户] 关键词索引怎么做 缓存怎么加',
    '[用户] 关键词索引怎么做 缓存怎么加',
    '[用户] 关键词索引怎么做 缓存怎么加',
    '[用户] 关键词索引怎么做 缓存怎么加',
  ].join('\n');
  const dumpId = insertSummary(db, {
    sessionId: 's1', kind: 'turn', title: '连续提问',
    body: dumpBody, hash: 'h-dump', periodFrom: now - 3600000, periodTo: now - 3500000,
  });
  indexSummaryTerms(db, dumpId, dumpBody);

  // 有答案：内容短一半，但带助手结论
  const answerBody = '[用户] 关键词索引怎么做 缓存怎么加\n[助手] 用倒排表，加缓存键带版本号。';
  const answerId = insertSummary(db, {
    sessionId: 's1', kind: 'turn', title: '结论',
    body: answerBody, hash: 'h-answer', periodFrom: now - 3500000, periodTo: now - 3400000,
  });
  indexSummaryTerms(db, answerId, answerBody);

  // 关闭降权时：内容更长的「无答案」那条分数更高（这就是原来的 bug）
  invalidateRecallCache();
  const off = gate(db, '关键词 索引 缓存', { limit: 2, threshold: 0.1, userOnlyPenalty: 1 });
  assert.equal(off.hits[0].id, dumpId, '关闭降权时，堆得多的那条天然占优');

  // 打开降权后：有答案的那条必须翻上来
  invalidateRecallCache();
  const on = gate(db, '关键词 索引 缓存', { limit: 2, threshold: 0.1, userOnlyPenalty: 0.3 });
  assert.equal(on.hits[0].id, answerId, '开启降权后，有助手回答的那条应该排第一');
  assert.equal(on.hits[0].diag.dump, 1, '有回答的摘要不该被降权');
  const dumpHit = on.hits.find((h) => h.id === dumpId);
  if (dumpHit) assert.equal(dumpHit.diag.dump, 0.3, '无回答的摘要要标注降权系数');

  cleanup();
});

test('降权系数进缓存键：切设置不能复用上一份结果', () => {
  const { db, cleanup } = freshDb();
  const now = Date.now();
  const dumpBody = '[用户] 缓存键测试\n[用户] 缓存键测试\n[用户] 缓存键测试';
  const dumpId = insertSummary(db, {
    sessionId: 's1', kind: 'turn', title: '堆',
    body: dumpBody, hash: 'h-d', periodFrom: now - 3600000, periodTo: now - 3500000,
  });
  indexSummaryTerms(db, dumpId, dumpBody);
  const body = '[用户] 缓存键测试\n[助手] 有答案。';
  const ansId = insertSummary(db, {
    sessionId: 's1', kind: 'turn', title: '答案',
    body, hash: 'h-a', periodFrom: now - 3500000, periodTo: now - 3400000,
  });
  indexSummaryTerms(db, ansId, body);

  invalidateRecallCache();
  const a = gate(db, '缓存键 测试', { limit: 2, threshold: 0.1, userOnlyPenalty: 1 });
  const b = gate(db, '缓存键 测试', { limit: 2, threshold: 0.1, userOnlyPenalty: 0.3 });
  assert.notEqual(a.hits[0].id, b.hits[0].id, '同一个 query 在两种降权设置下排序必须不同（否则缓存串味）');
  assert.equal(b.hits[0].id, ansId);
  cleanup();
});
