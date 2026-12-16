/**
 * 标前自查官 · AI 条款抽取接口（腾讯云 SCF Node.js 事件函数版）
 * 入口：exports.main_handler = async (event, context) => {...}
 * 运行时：Node.js 18/20（全局 fetch）；通过「函数 URL」触发，获得永久公网地址。
 *
 * 逻辑与 EdgeOne functions/api/extract.js 完全一致：
 *   规则预筛候选句段 → 分批调 OpenAI 兼容 /chat/completions → source_quote 原文子串校验
 *   → 服务端重算 risk_level → 返回 { ok, filename, clauseCount, clauses, warnings }
 *
 * 安全约定：AI_GATEWAY_API_KEY / AI_GATEWAY_BASE_URL / AI_GATEWAY_MODEL 只从 process.env 读取，
 * 严禁把这三个值写进前端、仓库、README 或任何文件。
 */
'use strict';

const MAX_TEXT = 60000;        // 入参文本上限（字符）
const MAX_BATCH = 3500;        // 每批送模型的候选文本上限（控制单次生成时长，避免网关超时）
const MAX_BATCHES = 3;         // 最多分批数
const MAX_TOKENS = 2500;       // 模型输出上限（配合每批≤12条，避免长输出触发网关 504 / JSON 截断）
const TIMEOUT_MS = 25000;      // 单批调用超时
const MAX_BODY = 102400;       // 请求体上限（约 100K 字符，与 60000 字符文本上限相容）

const KEYWORDS = ('资格 资质 业绩 注册资本 证书 建造师 安全生产许可证 社保 财务 信用 失信 联合体 分包 ' +
  '投标保证金 最高投标限价 招标控制价 投标有效期 工期 质保 缺陷责任期 付款 签字 盖章 签章 密封 正本 副本 ' +
  '份数 装订 上传 开标 解密 截止时间 否决 无效 废标 不予受理 实质性 ★ ▲ 承诺函 原件 扫描件 联合体协议 ' +
  '算术错误 备选方案').split(/\s+/);

const RISK_WORDS = ['否决', '无效', '废标', '取消资格', '不予受理', '不得参加'];
const HEAD_RE = /^(第[一二三四五六七八九十百\d]+[章节卷部分]|[一二三四五六七八九十]+、|（[一二三四五六七八九十\d]+）|\d+(\.\d+)+[、.．\s]|附件\s*\d)/;

const CATEGORIES = ['qualification', 'format', 'technical', 'commercial', 'time'];
const CHECK_TYPES = ['presence', 'threshold', 'deadline', 'format', 'qualification'];
const CONSEQUENCES = ['void_bid', 'score_deduction', 'clarification', 'none'];

function norm(s) {
  return String(s == null ? '' : s).replace(/\s+/g, '');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** 规则筛候选句段：按章节标题切分 + 关键词过滤，保留章节名，去重。 */
function pickCandidates(text) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  const seen = new Set();
  let section = '';
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    if (HEAD_RE.test(t) && t.length <= 60) { section = t; continue; }
    if (t.length < 8) continue;
    let hit = false;
    for (const k of KEYWORDS) { if (t.indexOf(k) !== -1) { hit = true; break; } }
    if (!hit) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ section, text: t });
  }
  return out;
}

/** 候选段分批：每批 ≤ MAX_BATCH 字符，最多 MAX_BATCHES 批；批内保留章节标记。 */
function makeBatches(cands) {
  const batches = [];
  let cur = '';
  let lastSec = null;
  let truncated = false;
  for (const c of cands) {
    const head = c.section && c.section !== lastSec ? '【章节：' + c.section + '】\n' : '';
    const piece = head + c.text + '\n';
    if (cur.length + piece.length > MAX_BATCH && cur) {
      batches.push(cur);
      cur = '';
      lastSec = null;
      if (batches.length >= MAX_BATCHES) { truncated = true; break; }
    }
    if (c.section && c.section !== lastSec) { cur += '【章节：' + c.section + '】\n'; lastSec = c.section; }
    cur += c.text + '\n';
  }
  if (cur && batches.length < MAX_BATCHES) batches.push(cur);
  else if (cur) truncated = true;
  return { batches, truncated };
}

const SYSTEM_PROMPT = [
  '你是招标文件合规条款抽取器。从用户给出的招标文件候选文本中抽取所有会导致废标、扣分或需澄清的硬性要求。',
  '只输出一个 JSON 数组，不要输出任何解释文字、不要输出 markdown 代码块。',
  '每个元素字段：source_quote, source_section, category, check_type, requirement, acceptance_criteria, is_starred, threshold, deadline, evidence_required, risk_level, fail_consequence, risk_reason, confidence, needs_human_review。',
  'source_quote 必须是输入文本中的逐字连续子串，不得改写、不得拼接不相邻句子。',
  'category 枚举：qualification/format/technical/commercial/time；check_type 枚举：presence/threshold/deadline/format/qualification；fail_consequence 枚举：void_bid/score_deduction/clarification/none。',
  'risk_level 取 red/yellow/green；confidence 取 0~1；is_starred/needs_human_review 取布尔。',
  'threshold/deadline 无则填 null；requirement 用一句话写清投标人必须做到什么（含具体数值/时点/份数）。',
  '只抽取文本中明确写出的要求，不要用常识补全。',
  '每批最多输出 12 条最重要的条款（优先废标/否决/无效级），务必输出完整闭合的 JSON 数组，控制长度避免被截断。',
  '【章节：…】是章节标记、不是原文，source_quote 必须取自正文句子，严禁引用或包含【章节：标记行。',
].join('\n');

async function callGateway(env, batchText) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await callOnce(env, batchText); }
    catch (e) {
      lastErr = e;
      const m = String(e && e.message || e);
      if (attempt === 0 && /504|502|503|abort|timeout|empty_content/i.test(m)) { await sleep(1500); continue; }
      throw e;
    }
  }
  throw lastErr;
}

async function callOnce(env, batchText) {
  const base = String(env.AI_GATEWAY_BASE_URL || '').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + env.AI_GATEWAY_API_KEY,
      },
      body: JSON.stringify({
        model: env.AI_GATEWAY_MODEL,
        temperature: 0.1,
        max_tokens: MAX_TOKENS,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: batchText },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      await res.text().catch(() => '');
      throw new Error('gateway_http_' + res.status);
    }
    const data = await res.json();
    const ch0 = data && data.choices && data.choices[0];
    const msg = ch0 && ch0.message;
    const content = msg ? String(msg.content || '') : '';
    if (!content) {
      throw new Error('empty_content finish=' + (ch0 && ch0.finish_reason) +
        ' keys=' + (msg ? Object.keys(msg).join(',') : 'no-msg'));
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

function salvageObjects(s) {
  const out = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        try { const o = JSON.parse(s.slice(start, i + 1)); if (o && typeof o === 'object' && o.source_quote) out.push(o); } catch (e) { /* 跳过不完整对象 */ }
        start = -1;
      }
    }
  }
  return out;
}

function parseArray(content) {
  let s = String(content || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a !== -1 && b > a) s = s.slice(a, b + 1);
  try {
    const v = JSON.parse(s);
    if (Array.isArray(v)) return v;
    if (v && Array.isArray(v.clauses)) return v.clauses;
  } catch (e) { /* 输出可能被 max_tokens 截断，尝试抢救完整对象 */ }
  const salvaged = salvageObjects(s);
  if (salvaged.length) return salvaged;
  throw new Error('model_output_not_array');
}

/** 服务端重算风险：以原文后果表述为准，不信任模型。 */
function recomputeRisk(quote, contextText, isStarred) {
  const hay = quote + '\n' + contextText;
  if (isStarred || /★|▲/.test(quote)) return 'red';
  for (const w of RISK_WORDS) { if (hay.indexOf(w) !== -1) return 'red'; }
  if (/加分/.test(hay)) return 'green';
  return 'yellow';
}

function contextOf(fullText, quote) {
  const i = fullText.indexOf(quote);
  if (i === -1) {
    const nq = norm(quote);
    const lines = fullText.split(/\r?\n/);
    for (const ln of lines) { if (nq && norm(ln).indexOf(nq) !== -1) return ln; }
    return '';
  }
  const start = fullText.lastIndexOf('\n', i) + 1;
  let end = fullText.indexOf('\n', i + quote.length);
  if (end === -1) end = fullText.length;
  return fullText.slice(start, end);
}

function sanitize(item, fullText, normFull) {
  if (!item || typeof item !== 'object') return null;
  const quote = typeof item.source_quote === 'string' ? item.source_quote.trim() : '';
  if (!quote) return null;
  if (quote.indexOf('【章节：') !== -1) return null;
  if (normFull.indexOf(norm(quote)) === -1) return null;
  const isStarred = item.is_starred === true;
  const ctx = contextOf(fullText, quote);
  const risk = recomputeRisk(quote, ctx, isStarred);
  const conf = Math.max(0, Math.min(1, Number(item.confidence)));
  const confidence = Number.isFinite(conf) ? conf : 0.5;
  const cat = CATEGORIES.indexOf(item.category) !== -1 ? item.category : 'commercial';
  const ct = CHECK_TYPES.indexOf(item.check_type) !== -1 ? item.check_type : 'presence';
  const fc = CONSEQUENCES.indexOf(item.fail_consequence) !== -1 ? item.fail_consequence : 'none';
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    source_quote: quote,
    source_section: str(item.source_section),
    category: cat,
    check_type: ct,
    requirement: str(item.requirement),
    acceptance_criteria: str(item.acceptance_criteria),
    is_starred: isStarred,
    threshold: item.threshold == null ? null : str(item.threshold) || null,
    deadline: item.deadline == null ? null : str(item.deadline) || null,
    evidence_required: str(item.evidence_required),
    risk_level: risk,
    fail_consequence: fc,
    risk_reason: str(item.risk_reason),
    confidence: confidence,
    needs_human_review: item.needs_human_review === true || confidence < 0.6,
  };
}

/** 核心抽取流水线（与 EdgeOne 版一致），返回 { status, payload }。 */
async function runExtract(text, filename, env) {
  if (!text.trim()) return { status: 400, payload: { ok: false, error: 'empty_text', detail: 'text 不能为空' } };
  if (text.length > MAX_TEXT) {
    return { status: 400, payload: { ok: false, error: 'text_too_long', detail: '文本长度 ' + text.length + ' 超过上限 ' + MAX_TEXT + ' 字符，请粘贴关键章节或先做候选筛选' } };
  }
  if (!env.AI_GATEWAY_API_KEY || !env.AI_GATEWAY_BASE_URL || !env.AI_GATEWAY_MODEL) {
    return { status: 500, payload: { ok: false, error: 'missing_env', detail: '服务端缺少 AI_GATEWAY_API_KEY / AI_GATEWAY_BASE_URL / AI_GATEWAY_MODEL 环境变量' } };
  }

  const warnings = [];
  const cands = pickCandidates(text);
  if (!cands.length) {
    return { status: 422, payload: { ok: false, error: 'no_candidates', detail: '规则筛选未命中任何候选条款，请确认文本包含资格/保证金/否决等关键内容' } };
  }
  const { batches, truncated } = makeBatches(cands);
  if (truncated) warnings.push('候选文本超过 ' + MAX_BATCHES + ' 批上限，已截取前部候选');

  const cleanText = text.split(/\r?\n/).filter(ln => !/^【章节：.*】\s*$/.test(ln.trim())).join('\n');
  const normFull = norm(cleanText);
  const merged = [];
  const seenQuote = new Set();
  let dropped = 0;
  let batchErrors = 0;

  for (let i = 0; i < batches.length; i++) {
    if (i > 0) await sleep(1200);
    let content;
    try {
      content = await callGateway(env, batches[i]);
    } catch (e) {
      batchErrors++;
      const msg = String(e && e.message || e);
      if (/abort/i.test(msg)) warnings.push('第 ' + (i + 1) + ' 批调用超时');
      else warnings.push('第 ' + (i + 1) + ' 批网关错误（' + msg.slice(0, 40) + '）');
      continue;
    }
    let arr;
    try { arr = parseArray(content); }
    catch (e) { batchErrors++; warnings.push('第 ' + (i + 1) + ' 批输出非JSON(len=' + String(content).length + ')'); continue; }
    for (const it of arr) {
      const c = sanitize(it, cleanText, normFull);
      if (!c) { dropped++; continue; }
      const k = norm(c.source_quote);
      if (seenQuote.has(k)) continue;
      seenQuote.add(k);
      merged.push(c);
    }
  }

  if (dropped) warnings.push('丢弃 ' + dropped + ' 条原文引用校验未通过的条目');
  if (!merged.length) {
    return {
      status: batchErrors ? 502 : 422,
      payload: {
        ok: false, error: batchErrors ? 'gateway_error' : 'no_valid_clauses',
        detail: batchErrors ? '全部批次调用失败：' + warnings.join('；').slice(0, 300) : '模型未返回可通过原文校验的有效条款',
      },
    };
  }
  return { status: 200, payload: { ok: true, filename: filename, clauseCount: merged.length, clauses: merged, warnings: warnings } };
}

/* ---------- 投标体检（action=assess，模拟评标，单次调用） ---------- */

const ASSESS_VERDICTS = ['pass', 'conditional', 'fail', 'unknown'];
const ASSESS_STAGE_STATUS = ['pass', 'fail', 'manual', 'na'];
const ASSESS_ITEM_VERDICTS = ['met', 'unmet', 'manual', 'unknown'];
const MAX_ASSESS_CLAUSES = 10;   // DeepSeek 实测：10 条稳定，12+ 条输出易截断；选条≤10，截断再减半重试

/* 选条类别：10 条内尽量覆盖这些与 profile 相关的类别，其余按红→黄→绿补齐 */
const ASSESS_GROUPS = [
  { key: 'price', re: /报价|最高投标限价|招标控制价|限价/ },
  { key: 'bond', re: /承诺函|保证金|担保/ },
  { key: 'qual', re: /资质|总承包|资质等级/ },
  { key: 'person', re: /项目经理|建造师|安全员|B证|安全生产考核/ },
  { key: 'perf', re: /业绩|类似工程|类似项目/ },
  { key: 'time', re: /投标有效期|工期|日历天|竣工/ },
  { key: 'joint', re: /联合体/ },
  { key: 'credit', re: /营业执照|信用|社保|财务|失信/ },
];

function clauseText(c) {
  return [c.requirement, c.materials, c.quote, c.locator].map(x => String(x == null ? '' : x)).join('\n');
}

/** 读 profile 选条：类别覆盖优先（缺材料/低业绩/有报价的类别前置），每类取最高风险一条，剩余名额红→黄→绿补齐。 */
function selectAssessClauses(clauses, profile) {
  const w = { red: 0, yellow: 1, green: 2 };
  const riskW = c => (w[c && c.risk] == null ? 3 : w[c.risk]);
  const uniq = []; const seen = new Set();
  for (const c of clauses) {
    if (!c || typeof c.id !== 'string' || seen.has(c.id)) continue;
    seen.add(c.id); uniq.push(c);
  }
  const mats = Array.isArray(profile && profile.materials) ? profile.materials.join(' ') : '';
  const boost = {};
  if (Number(profile && profile.price) > 0) boost.price = 2;
  if (!/承诺函|保证金/.test(mats)) boost.bond = 2;
  if (!(Number(profile && profile.perfCount) >= 2)) boost.perf = 1;
  if (!/资质/.test(mats)) boost.qual = 1;
  const groups = ASSESS_GROUPS.slice().sort((a, b) => (boost[b.key] || 0) - (boost[a.key] || 0));
  const picked = []; const pickedIds = new Set();
  for (const g of groups) {
    if (picked.length >= MAX_ASSESS_CLAUSES) break;
    const hit = uniq.filter(c => !pickedIds.has(c.id) && g.re.test(clauseText(c))).sort((a, b) => riskW(a) - riskW(b))[0];
    if (hit) { pickedIds.add(hit.id); picked.push(hit); }
  }
  const rest = uniq.filter(c => !pickedIds.has(c.id)).sort((a, b) => riskW(a) - riskW(b));
  for (const c of rest) {
    if (picked.length >= MAX_ASSESS_CLAUSES) break;
    pickedIds.add(c.id); picked.push(c);
  }
  return picked;
}

const ASSESS_SYSTEM_PROMPT = [
  '你是投标可行性体检器（模拟评标）。根据企业条件 profile 与招标文件条款 clauses，按形式评审/资格评审/响应性评审三关判断企业能否通过。',
  '只输出一个严格 JSON 对象：不要任何解释文字，不要 markdown 代码块，务必完整闭合所有括号，总输出尽量短。',
  '字段：verdict: pass|conditional|fail|unknown（总体初判）；summary: ≤50字结论；',
  'stages: 恰好3个元素，name 依次为"形式评审""资格评审""响应性评审"，status: pass|fail|manual|na，note ≤30字；',
  'items: 数组最多8项，每项 {clause_id, verdict: met|unmet|manual|unknown, reason≤30字, gap≤30字, action≤30字, confidence(0~1)}；',
  'fix_plan: 数组最多3项，每项 {change≤40字(最小改动), effect≤40字(能解决什么), clauses(涉及clause_id数组), effort: 低|中|高}；warnings: 字符串数组最多3条，每条≤40字。',
  '规则：',
  '- clause_id 必须取自输入 clauses 中存在的 id，严禁编造条款或 id。',
  '- 报价 vs 最高限价：从 project.meta 或 clauses 解析限价数值，能拿到就直接比较，报价超过限价判 unmet；拿不到限价数值则相关判定标 manual，不要臆测。',
  '- 资质/人员证书/业绩/材料：按 profile 与条款比较，明确缺或不满足判 unmet；信息不足以判断判 manual 或 unknown，不要硬判。',
  '- 只输出关键判定（优先 unmet/manual/unknown），items 总数不超过 8 条，reason/gap/action 各≤30字，fix_plan 不超过 3 条，控制长度避免被截断。',
  '- 不承诺一定中标，也不断言一定会废标；这是初判，最终以招标文件原文与评标委员会为准。',
  '- assumptions 非空时，把每条假设当作已成立重新判定，并在 summary 开头点明"假设下"。',
  '- 形式评审关注签字/盖章/密封/份数/格式；资格评审关注资质/证书/业绩/财务/社保；响应性评审关注报价/保证金/承诺函/实质性响应/工期。',
].join('\n');

function clip(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; }

async function callAssessOnce(env, userContent) {
  const base = String(env.AI_GATEWAY_BASE_URL || '').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.AI_GATEWAY_API_KEY },
      body: JSON.stringify({
        model: env.AI_GATEWAY_MODEL, temperature: 0.1, max_tokens: 2500,
        messages: [{ role: 'system', content: ASSESS_SYSTEM_PROMPT }, { role: 'user', content: userContent }],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) { await res.text().catch(() => ''); throw new Error('gateway_http_' + res.status); }
    const data = await res.json();
    const ch0 = data && data.choices && data.choices[0];
    const msg = ch0 && ch0.message;
    const content = msg ? String(msg.content || '') : '';
    if (!content) throw new Error('empty_content finish=' + (ch0 && ch0.finish_reason));
    return { content: content, finishReason: String((ch0 && ch0.finish_reason) || '') };
  } finally { clearTimeout(timer); }
}

async function callAssessGateway(env, userContent) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await callAssessOnce(env, userContent); }
    catch (e) {
      lastErr = e;
      const m = String(e && e.message || e);
      if (attempt === 0 && /504|502|503|abort|timeout|empty_content/i.test(m)) { await sleep(1500); continue; }
      throw e;
    }
  }
  throw lastErr;
}

function parseObject(content) {
  let s = String(content || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('{');
  if (a === -1) throw new Error('model_output_not_object');
  const b = s.lastIndexOf('}');
  if (b > a) {
    try { const v = JSON.parse(s.slice(a, b + 1)); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (e) { /* 继续抢救 */ }
  }
  // 截断抢救：扫描括号栈找最大完整对象；找不到则机械补全闭合符号（不编造任何内容）
  const stack = []; let inStr = false, esc = false, end = -1;
  for (let i = a; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') { stack.pop(); if (!stack.length) { end = i; break; } }
  }
  if (end !== -1) {
    try { const v = JSON.parse(s.slice(a, end + 1)); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (e) { /* 继续补全 */ }
  }
  let t = s.slice(a);
  if (inStr) t += '"';
  t = t.replace(/,\s*$/, '');
  t = t.replace(/,\s*"[^"]*"\s*:\s*$/, '');
  t = t.replace(/,\s*"[^"]*"\s*$/, '');
  for (let i = stack.length - 1; i >= 0; i--) t += stack[i] === '{' ? '}' : ']';
  try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (e) { /* 放弃 */ }
  throw new Error('model_output_not_object');
}

async function runAssess(body, env) {
  const profile = body && body.profile;
  const clauses = body && body.clauses;
  const project = body && body.project;
  if (!profile || typeof profile !== 'object') return { status: 400, payload: { ok: false, error: 'bad_request', detail: '缺少 profile' } };
  if (!Array.isArray(clauses) || !clauses.length) return { status: 400, payload: { ok: false, error: 'bad_request', detail: '缺少 clauses' } };
  if (!env.AI_GATEWAY_API_KEY || !env.AI_GATEWAY_BASE_URL || !env.AI_GATEWAY_MODEL) {
    return { status: 500, payload: { ok: false, error: 'missing_env', detail: '服务端缺少 AI_GATEWAY_API_KEY / AI_GATEWAY_BASE_URL / AI_GATEWAY_MODEL 环境变量' } };
  }
  const assumptions = Array.isArray(body.assumptions) ? body.assumptions.filter(x => typeof x === 'string').slice(0, 6) : [];
  const picked = selectAssessClauses(clauses, profile);
  if (!picked.length) return { status: 400, payload: { ok: false, error: 'bad_request', detail: 'clauses 中没有有效的条款 id' } };
  const toCompact = list => list.map(c => ({ id: c.id, risk: c.risk, requirement: clip(c.requirement, 110), materials: clip(c.materials, 70), locator: clip(c.locator, 40), quote: clip(c.quote, 110) }));
  const warnings = [];
  if (picked.length < clauses.length) warnings.push('本次仅体检最高风险/最相关 ' + picked.length + ' 条条款，其余需人工核对');
  const buildUser = (list, strict) => {
    const o = {
      project: { title: clip(project && project.title, 80), meta: clip(project && project.meta, 500) },
      profile: profile, assumptions: assumptions, clauses: toCompact(list),
    };
    if (strict) o.output_rule = '更严格：只输出完整闭合的纯 JSON，不要解释；items≤5，reason/gap/action≤20字，fix_plan≤2，总输出尽量短';
    return JSON.stringify(o);
  };
  const call = async (list, strict) => {
    try { return await callAssessGateway(env, buildUser(list, strict)); }
    catch (e) {
      const m = String(e && e.message || e);
      const code = (m.match(/gateway_http_\d+/) || [])[0];
      if (code && /_(402|429)$/.test(code)) return { quota: true, error: code, detail: 'AI 额度/频率暂时不足，请稍后再试' };
      return { failed: true, detail: /abort/i.test(m) ? '体检调用超时' : '体检网关错误（' + m.slice(0, 40) + '）' };
    }
  };
  let used = picked;
  let att = await call(used, false);
  if (att.quota) return { status: 502, payload: { ok: false, error: att.error, detail: att.detail } };
  if (att.failed) return { status: 502, payload: { ok: false, error: 'gateway_error', detail: att.detail } };
  let obj = null;
  try { obj = parseObject(att.content); } catch (e) { /* 进入减半重试 */ }
  if (!obj || att.finishReason === 'length') {
    // 截断/解析失败：clauses 减半（10→5）＋更严格要求，重试一次
    const half = used.slice(0, Math.max(1, Math.floor(used.length / 2)));
    const att2 = await call(half, true);
    if (att2.quota) return { status: 502, payload: { ok: false, error: att2.error, detail: att2.detail } };
    if (!att2.failed) {
      let obj2 = null;
      try { obj2 = parseObject(att2.content); } catch (e) { /* 仍失败 */ }
      if (obj2) { obj = obj2; used = half; warnings.push('首次输出过长/不完整，已减半至 ' + half.length + ' 条重试成功'); }
    }
    if (!obj) {
      return { status: 502, payload: { ok: false, error: 'model_output_not_json', detail: '模型输出不是合法 JSON（已自动减半重试一次）。请稍后重试' } };
    }
  }
  const ids = new Set(used.map(c => c.id));

  const verdict = ASSESS_VERDICTS.indexOf(obj.verdict) !== -1 ? obj.verdict : 'unknown';
  const summary = clip(obj.summary, 50);
  const stageNames = ['形式评审', '资格评审', '响应性评审'];
  const stages = stageNames.map((name, i) => {
    const s = (Array.isArray(obj.stages) && obj.stages[i]) || {};
    const st = ASSESS_STAGE_STATUS.indexOf(s.status) !== -1 ? s.status : 'manual';
    return { name: name, status: st, note: clip(s.note, 60) };
  });
  let dropped = 0; const items = [];
  if (Array.isArray(obj.items)) for (const it of obj.items) {
    if (!it || typeof it.clause_id !== 'string' || !ids.has(it.clause_id)) { dropped++; continue; }
    if (items.length >= 8) break;
    const v = ASSESS_ITEM_VERDICTS.indexOf(it.verdict) !== -1 ? it.verdict : 'unknown';
    const conf = Math.max(0, Math.min(1, Number(it.confidence)));
    items.push({ clause_id: it.clause_id, verdict: v, reason: clip(it.reason, 30), gap: clip(it.gap, 30), action: clip(it.action, 30), confidence: Number.isFinite(conf) ? conf : 0.5 });
  }
  if (dropped) warnings.push('丢弃 ' + dropped + ' 条引用了不存在条款的判定');
  const fix_plan = [];
  if (Array.isArray(obj.fix_plan)) for (const f of obj.fix_plan) {
    if (!f || fix_plan.length >= 3) continue;
    const cls = Array.isArray(f.clauses) ? f.clauses.filter(x => ids.has(x)) : [];
    fix_plan.push({ change: clip(f.change, 40), effect: clip(f.effect, 40), clauses: cls, effort: ['低', '中', '高'].indexOf(f.effort) !== -1 ? f.effort : '中' });
  }
  const outWarnings = Array.isArray(obj.warnings) ? obj.warnings.filter(x => typeof x === 'string').map(x => clip(x, 60)).slice(0, 3) : [];
  return { status: 200, payload: { ok: true, verdict, summary, stages, items, fix_plan, warnings: warnings.concat(outWarnings).slice(0, 3), assessedCount: used.length, assumptions } };
}

/* ---------- SCF 函数 URL 适配（事件格式 + CORS） ---------- */

const DEFAULT_ORIGIN = 'https://h499814913-cmd.github.io';

function corsHeaders(event) {
  const allow = String(process.env.ALLOW_ORIGIN || DEFAULT_ORIGIN).split(/[,\s]+/).filter(Boolean);
  const h = (event && event.headers) || {};
  const origin = h.origin || h.Origin || '';
  let allowOrigin = allow[0] || DEFAULT_ORIGIN;
  if (origin && allow.indexOf(origin) !== -1) allowOrigin = origin;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) allowOrigin = origin; // 本地调试
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function resp(status, payload, cors) {
  return {
    statusCode: status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors),
    body: JSON.stringify(payload),
  };
}

exports.main_handler = async (event, context) => {
  const cors = corsHeaders(event);
  try {
    const rc = event && event.requestContext && event.requestContext.http;
    const method = String((event && event.httpMethod) || (rc && rc.method) || 'POST').toUpperCase();
    if (method === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
    if (method !== 'POST') return resp(405, { ok: false, error: 'method_not_allowed', detail: '仅支持 POST' }, cors);

    let raw = event && event.body;
    if (raw == null) raw = '';
    if (event && event.isBase64Encoded && typeof raw === 'string') raw = Buffer.from(raw, 'base64').toString('utf8');
    if (typeof raw !== 'string') raw = JSON.stringify(raw);
    if (!raw.trim()) return resp(400, { ok: false, error: 'empty_body', detail: '请求体为空' }, cors);
    if (raw.length > MAX_BODY) return resp(400, { ok: false, error: 'body_too_large', detail: '请求体超过 100KB 上限' }, cors);

    let body;
    try { body = JSON.parse(raw); }
    catch (e) { return resp(400, { ok: false, error: 'invalid_json', detail: '请求体不是合法 JSON' }, cors); }

    const env = process.env || {};
    if (body && body.action === 'assess') {
      const { status, payload } = await runAssess(body, env);
      return resp(status, payload, cors);
    }
    const text = body && typeof body.text === 'string' ? body.text : '';
    const filename = body && typeof body.filename === 'string' ? body.filename.slice(0, 200) : null;
    const { status, payload } = await runExtract(text, filename, env);
    return resp(status, payload, cors);
  } catch (e) {
    return resp(500, { ok: false, error: 'internal', detail: '服务端内部错误' }, cors);
  }
};