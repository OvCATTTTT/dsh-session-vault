// 检索相关度评估（第二版）—— 用真实提问 + 人工标注的 golden 摘要。
//
// 为什么有第二版：旧脚本用的 17 条手工 query 在当前库上已经复现不出来
// （把改动全 stash 掉跑纯旧版也是 11.8%），因为库一直在增量入库、
// 基准里的摘要 id 对应关系漂移了。旧数字不可信。
//
// 用法：
//   $env:VAULT_DATA_DIR = "<记忆库目录>"
//   node scripts/eval-recall-v2.mjs
//
// 标注规则见 test/fixtures/recall-baseline-v2.json 的 labelRule。
// 关键的一条：**只字面包含关键词的「用户消息堆」摘要不算相关** ——
// 用户问过这个问题，不代表库里有这个问题的答案。

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SessionVault } from '../src/core.js';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.VAULT_DATA_DIR;
if (!dataDir) {
  console.error('需要环境变量 VAULT_DATA_DIR 指向记忆库目录');
  process.exit(1);
}
const dshHome = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh');

const baseline = JSON.parse(readFileSync(join(here, '..', 'test', 'fixtures', 'recall-baseline-v2.json'), 'utf8'));
const vault = new SessionVault({ dataDir, sessionsRoot: join(dshHome, 'sessions'), dshHome, log: () => {} });
vault.open();

const LIMIT = 3;
const THRESHOLD = 0.3;

let top1Hit = 0;
let top3Hit = 0;
let scored = 0;      // 有 golden 的条数（分母）
let empty = 0;       // 标注时就没找到答案的条数
let noHits = 0;      // 检索一条都没返回
const misses = [];

for (const q of baseline.queries) {
  if (!q.golden || q.golden.length === 0) { empty++; continue; }
  scored++;
  const r = vault.recall(q.query, { readScope: 'all', limit: LIMIT, threshold: THRESHOLD });
  if (r.hits.length === 0) { noHits++; misses.push(`#${q.id} 无命中：${q.query.slice(0, 40)}`); continue; }

  const ids = r.hits.map((h) => h.id);
  const golden = new Set(q.golden);
  const at1 = golden.has(ids[0]);
  const at3 = ids.some((id) => golden.has(id));
  if (at1) top1Hit++;
  if (at3) top3Hit++;
  if (!at1) {
    misses.push(`#${q.id} top1=${ids[0]}（应是 ${q.golden.join('/')}）｜${q.query.slice(0, 40)}`);
  }
}

vault.close();

const pct = (n, d) => (d === 0 ? '-' : `${((n / d) * 100).toFixed(1)}%`);
console.log(`检索相关度评估（第二版，${baseline.queries.length} 条真实提问）`);
console.log('─'.repeat(56));
console.log(`可评估      ${scored} 条（另有 ${empty} 条标注时就没找到答案）`);
console.log(`top1 相关率 ${pct(top1Hit, scored)}  (${top1Hit}/${scored})`);
console.log(`top3 命中率 ${pct(top3Hit, scored)}  (${top3Hit}/${scored})`);
console.log(`完全无命中  ${noHits} 条`);
if (misses.length) {
  console.log('');
  console.log('未命中明细：');
  for (const m of misses) console.log(`  ${m}`);
}
