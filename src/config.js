/**
 * 配置默认值与归一化（纯函数，不依赖 DSH，可单测）。
 * 真正的 schemastery schema 在 src/index.js 里定义。import DSH 包的只有 src/index.js
 * 和 src/tools.js 两个文件。
 */

import { join } from 'node:path';

/**
 * 生成一份默认配置。
 * @param {{ dshHome: string }} env
 */
export function defaults(env) {
  const home = env.dshHome;
  return {
    enabled: true,
    // ⚠️ 这里**故意留空**，不要写成 join(home, 'session-vault')。
    //
    // 数据目录的解析只认 rawDataDir（用户原样填的）→ 位置指针 → 自动探测，
    // 见 src/datadir.js 的 resolveDataDir()。把旧路径填进默认值会有两个后果：
    //   1. 「配置里没写」和「配置里写了这个路径」在 cfg 上分不出来（0.4.11 就是
    //      这么丢掉指针的，表现是改了半天位置、重启还在老地方）
    //   2. 任何一处误用 cfg.dataDir 的代码都会**静默回到旧目录**，而且看起来
    //      完全正常 —— 用户迁到 D 盘之后旧目录又活过来，就是这么来的
    // 空字符串 = 明确表示「没配置」，让这类 bug 在类型上就写不出来。
    dataDir: '',
    sessionsRoot: join(home, 'sessions'),

    // ── 内容范围 ──
    //
    // 默认**只保存人和助手的对话**。
    // 工具调用 / 工具结果进「归档层」（可以搜、展开原文能看到），
    // 但**不参与摘要与关键词挖掘**（记忆层只有对话）。
    // 注入的系统提示 / 压缩摘要 / 思考过程不存。
    storeUser: true,
    storeAssistant: true,
    storeReasoning: false,
    storeToolCall: true,
    storeToolResult: true,
    storeSystem: false,
    storeDeveloper: false,
    storeCompactionSummary: false,
    maxEventChars: 200000,
    summaryMaxChars: 1200,
    ftsMaxChars: 20000,

    // ── 检索与提示 ──
    autoHint: true,
    hintThreshold: 0.35,
    hintMaxItems: 3,
    hintCooldownMin: 10,
    injectBoundaryNotice: true,
    spreadDepth: 2,
    spreadJump: 0.4,
    spreadThreshold: 0.15,

    // ── 没有答案的摘要降权 ──
    //
    // body 里一条 [助手] 回答都没有的摘要（连续追问堆成的、或被当成用户消息入库的
    // 上下文压缩摘要），逐字包含了历史上的用户提问 —— 任何一条旧 query 去查都会
    // 命中、分数还能打满，但里面没有答案。
    //
    // 实测：20 条真实提问里 18 条的 top1 被这类摘要吃掉。
    // 0.3 是饱和点（再降到 0.2 / 0.1 结果不再变化），选它留一点余量。
    // 1 = 关闭。基准见 scripts/eval-recall-v2.mjs。
    userOnlyPenalty: 0.3,

    // ── 联想模式 ──
    //
    // 一个下拉覆盖四种场景，用户不用去组合「范围 + 加成」两个参数：
    //
    //   auto   自动       近期优先，远期也参与（加成生效）
    //   recent 只看近期   硬过滤：只要最近 N 天的
    //   old    只看远期   硬过滤：只要 N 天之前的
    //   all    不分时间   纯关键词，完全不看时间（0.6.3 的原行为）
    //
    // 为什么「只看远期」时加成天然失效：加成只对 24 小时内生效，
    // 而远期模式的候选全部超过 N 天，recencyBonus 自动返回 0，不需要额外判断。
    recallMode: 'auto',
    recallWindowDays: 1,   // recent / old 模式用来切分「近期 / 远期」的分界天数

    // ── 时间加成（只在 recallMode=auto 时起作用）──
    //
    // 近期摘要加一点分，让「刚才在另一个会话聊的」浮上来。
    // 跨会话读场景下（会话 A 问、会话 B 二十分钟前刚聊过），
    // 「刚才聊的」价值远高于「三个月前的技术讨论」，而原来的打分完全不看时间。
    //
    // recentBoost = 0 时完全关闭（与 0.6.3 行为一致）。
    // 实测：0.1 在现有 17 条基准上让 top3 从 8/47 掉到 7/48，有轻微负面，
    // 所以默认关。想要「近期优先」建议直接用 recallMode=recent，比加成干净。
    recentBoostMin: 1440,  // 多少分钟内算「近期」，默认 1 天
    recentBoost: 0,        // 最高档加成；recentBoostMin 内 +boost，24 小时内 +boost/2

    // ── 关键词库 ──
    termMinDf: 2,
    termMaxCount: 8000,
    minEdgeHits: 2,
    mutedTerms: [],
    pinnedTerms: [],

    // ── 扩散性能护栏 ──
    maxNeighbors: 30,
    maxFrontier: 100,
    maxSpreadTerms: 400,

    // ── 分会话策略 ──
    sessionStore: {},
    sessionRead: {},
    workspaceStore: {},
    workspaceRead: {},

    // ── 运维 ──
    scanIntervalSec: 300,
    // 词向量（PPMI + SVD）多久重训一次。默认 6 小时。
    //
    // 这套训练是**全量**的（从零重算），不是增量 —— PPMI 的分母是全局统计量，
    // 新内容一进来旧值就该重算，所以增量在数学上没有意义。
    // 但实测训练只要 700ms（QR 分解 O(词数×k²)，内容变多影响很小），全量完全够用。
    // 设 0 关闭。
    vectorTrainIntervalSec: 21600,
    spoolEnabled: true,
    debug: false,
  };
}

/** 数值收敛到 [min,max]，非法值（含 null / '' / NaN）退回 fallback。 */
export function clampNumber(value, { min, max, fallback }) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

/**
 * 把外部注入的配置和默认值合并，并做类型收敛。
 * 任何非法输入都退回默认值，绝不抛错 —— 插件不能因为配置写错而起不来。
 */
export function normalizeConfig(raw, env) {
  const base = defaults(env);
  const merged = { ...base, ...(raw && typeof raw === 'object' ? raw : {}) };

  const bool = (k) => {
    merged[k] = merged[k] !== false;
  };
  for (const k of [
    'enabled', 'storeUser', 'storeAssistant', 'storeReasoning', 'storeToolCall',
    'storeToolResult', 'storeSystem', 'storeDeveloper', 'storeCompactionSummary',
    'autoHint', 'injectBoundaryNotice', 'spoolEnabled', 'debug',
  ]) bool(k);

  merged.dataDir = String(merged.dataDir || base.dataDir);
  merged.sessionsRoot = String(merged.sessionsRoot || base.sessionsRoot);

  merged.hintThreshold = clampNumber(merged.hintThreshold, { min: 0.05, max: 0.95, fallback: base.hintThreshold });
  merged.hintMaxItems = Math.round(clampNumber(merged.hintMaxItems, { min: 1, max: 8, fallback: base.hintMaxItems }));
  merged.hintCooldownMin = clampNumber(merged.hintCooldownMin, { min: 0, max: 1440, fallback: base.hintCooldownMin });
  merged.spreadDepth = Math.round(clampNumber(merged.spreadDepth, { min: 0, max: 4, fallback: base.spreadDepth }));
  merged.spreadJump = clampNumber(merged.spreadJump, { min: 0.1, max: 1, fallback: base.spreadJump });
  merged.spreadThreshold = clampNumber(merged.spreadThreshold, { min: 0.01, max: 0.9, fallback: base.spreadThreshold });
  merged.recentBoostMin = Math.round(clampNumber(merged.recentBoostMin, { min: 5, max: 43200, fallback: base.recentBoostMin }));
  merged.recentBoost = clampNumber(merged.recentBoost, { min: 0, max: 0.3, fallback: base.recentBoost });
  // 联想模式：非法值退回 auto。天数限制在 1~3650，避免 0 天把窗口算成空集。
  const RECALL_MODES = ['auto', 'recent', 'old', 'all'];
  merged.recallMode = RECALL_MODES.includes(merged.recallMode) ? merged.recallMode : base.recallMode;
  merged.recallWindowDays = Math.round(clampNumber(merged.recallWindowDays, { min: 1, max: 3650, fallback: base.recallWindowDays }));
  // 用户消息堆降权系数：0.05~1，1 = 关闭。低于 0.05 等于直接毙掉这类摘要。
  merged.userOnlyPenalty = clampNumber(merged.userOnlyPenalty, { min: 0.05, max: 1, fallback: base.userOnlyPenalty });
  merged.maxEventChars = Math.round(clampNumber(merged.maxEventChars, { min: 1000, max: 5000000, fallback: base.maxEventChars }));
  merged.summaryMaxChars = Math.round(clampNumber(merged.summaryMaxChars, { min: 200, max: 20000, fallback: base.summaryMaxChars }));
  merged.ftsMaxChars = Math.round(clampNumber(merged.ftsMaxChars, { min: 500, max: 500000, fallback: base.ftsMaxChars }));
  merged.scanIntervalSec = Math.round(clampNumber(merged.scanIntervalSec, { min: 0, max: 86400, fallback: base.scanIntervalSec }));
  merged.vectorTrainIntervalSec = Math.round(clampNumber(merged.vectorTrainIntervalSec, { min: 0, max: 604800, fallback: base.vectorTrainIntervalSec }));
  merged.termMinDf = Math.round(clampNumber(merged.termMinDf, { min: 1, max: 50, fallback: base.termMinDf }));
  merged.termMaxCount = Math.round(clampNumber(merged.termMaxCount, { min: 0, max: 200000, fallback: base.termMaxCount }));
  merged.minEdgeHits = Math.round(clampNumber(merged.minEdgeHits, { min: 1, max: 20, fallback: base.minEdgeHits }));
  merged.maxNeighbors = Math.round(clampNumber(merged.maxNeighbors, { min: 3, max: 500, fallback: base.maxNeighbors }));
  merged.maxFrontier = Math.round(clampNumber(merged.maxFrontier, { min: 5, max: 2000, fallback: base.maxFrontier }));
  merged.maxSpreadTerms = Math.round(clampNumber(merged.maxSpreadTerms, { min: 20, max: 20000, fallback: base.maxSpreadTerms }));

  merged.mutedTerms = Array.isArray(merged.mutedTerms) ? merged.mutedTerms.map(String).slice(0, 500) : [];
  merged.pinnedTerms = Array.isArray(merged.pinnedTerms) ? merged.pinnedTerms.map(String).slice(0, 500) : [];

  // 分会话策略：必须是「字符串 → 字符串」的对象，其它形状一律丢弃
  const dict = (v) => {
    const out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    let n = 0;
    for (const [k, val] of Object.entries(v)) {
      if (n >= 5000) break;
      if (typeof k !== 'string' || !k) continue;
      out[k] = String(val ?? '');
      n += 1;
    }
    return out;
  };
  merged.sessionStore = dict(merged.sessionStore);
  merged.sessionRead = dict(merged.sessionRead);
  merged.workspaceStore = dict(merged.workspaceStore);
  merged.workspaceRead = dict(merged.workspaceRead);
  merged.sessionList = Array.isArray(merged.sessionList) ? merged.sessionList : [];

  return merged;
}
