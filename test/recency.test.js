// 时间加成：近期摘要提权。这是「跨会话近期」功能的核心，
// 但它只在有近期内容时生效，所以用纯函数单测覆盖，不依赖真实库。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { recencyBonus } from '../src/recall.js';

const MIN = 60000;
const now = Date.UTC(2026, 11, 1, 6, 0, 0);

test('recencyBonus: 窗口内给满额加成', () => {
  // 10 分钟前 → 满额
  assert.equal(recencyBonus(now - 10 * MIN, now, 120, 0.1), 0.1);
  // 正好在窗口边界上也算
  assert.equal(recencyBonus(now - 120 * MIN, now, 120, 0.1), 0.1);
});

test('recencyBonus: 24 小时内减半', () => {
  // 3 小时前（超过 120 分钟窗口，但在 24 小时内）
  assert.equal(recencyBonus(now - 180 * MIN, now, 120, 0.1), 0.05);
  // 边界：24 小时整
  assert.equal(recencyBonus(now - 1440 * MIN, now, 120, 0.1), 0.05);
});

test('recencyBonus: 超过 24 小时不给加成', () => {
  // 25 小时前
  assert.equal(recencyBonus(now - 1441 * MIN, now, 120, 0.1), 0);
  // 100 小时前（基准里的典型年龄）
  assert.equal(recencyBonus(now - 101 * 60 * MIN, now, 120, 0.1), 0);
});

test('recencyBonus: boost=0 时恒为 0（默认关闭）', () => {
  // 这是关键保护：默认配置必须与 0.6.3 行为完全一致
  assert.equal(recencyBonus(now - 1 * MIN, now, 120, 0), 0);
  assert.equal(recencyBonus(now - 1 * MIN, now, 120, undefined), 0);
});

test('recencyBonus: 时间缺失或异常时返回 0', () => {
  assert.equal(recencyBonus(undefined, now, 120, 0.1), 0);
  assert.equal(recencyBonus(null, now, 120, 0.1), 0);
  assert.equal(recencyBonus(0, now, 120, 0.1), 0);
  // 未来时间（时钟漂移 / 数据异常）：不惩罚，返回 0
  assert.equal(recencyBonus(now + 60 * MIN, now, 120, 0.1), 0);
});

test('recencyBonus: 窗口可配置', () => {
  // 窗口缩到 30 分钟：60 分钟前就掉到半额
  assert.equal(recencyBonus(now - 20 * MIN, now, 30, 0.1), 0.1);
  assert.equal(recencyBonus(now - 60 * MIN, now, 30, 0.1), 0.05);
  // 窗口放大到 6 小时：3 小时前仍是满额
  assert.equal(recencyBonus(now - 180 * MIN, now, 360, 0.1), 0.1);
});

test('recencyBonus: 非法窗口退回 120 分钟', () => {
  // 0 / 负数 / NaN 都按默认 120 分钟算
  assert.equal(recencyBonus(now - 60 * MIN, now, 0, 0.1), 0.1);
  assert.equal(recencyBonus(now - 60 * MIN, now, -5, 0.1), 0.1);
  assert.equal(recencyBonus(now - 60 * MIN, now, NaN, 0.1), 0.1);
});
