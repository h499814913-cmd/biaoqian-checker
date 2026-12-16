/* 标前自查官 · 条款自查引擎 —— 原生 JS，无依赖，无构建 */
(function () {
  'use strict';
  var DATA = window.BIAOQIAN_DATA;
  if (!DATA || !DATA.projects || !DATA.projects.length) {
    document.getElementById('list').innerHTML =
      '<p class="empty">数据文件 data.js 缺失或损坏。</p>';
    return;
  }

  var SHORT = {
    A: { name: '项目一', sub: '洛龙区供水工程 EPC' },
    B: { name: '项目二', sub: '汝阳县 S240 公路改建' }
  };
  var RISK_CN = { red: '红线', yellow: '黄线', green: '绿线' };
  var LS_PROJ = 'bq.proj';
  var LS_CHECK = 'bq.checked.';
  var CHUNK = 30;
  var API_URL = window.BIAOQIAN_API_URL || '/api/extract';

  var state = {
    proj: null,
    filter: 'all',
    q: '',
    rendered: 0,
    filtered: [],
    expandAll: false
  };
  var checked = {};   // projKey -> { clauseId: true }
  var observer = null;

  /* ---------- utils ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function lsGet(k, fallback) {
    try { var v = localStorage.getItem(k); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) { /* 隐私模式等场景静默降级 */ }
  }
  function loadChecked(key) {
    try { return JSON.parse(lsGet(LS_CHECK + key, '{}')) || {}; }
    catch (e) { return {}; }
  }
  function saveChecked(key) { lsSet(LS_CHECK + key, JSON.stringify(checked[key] || {})); }
  function project() {
    for (var i = 0; i < DATA.projects.length; i++) {
      if (DATA.projects[i].key === state.proj) return DATA.projects[i];
    }
    return DATA.projects[0];
  }
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 300);
  }

  /* ---------- filtering ---------- */
  function applyFilter() {
    var p = project();
    var q = state.q.trim().toLowerCase();
    state.filtered = p.clauses.filter(function (c) {
      if (state.filter === 'hr' && !c.hr) return false;
      if (state.filter !== 'all' && state.filter !== 'hr' && c.risk !== state.filter) return false;
      if (q) {
        var hay = (c.id + ' ' + c.requirement + ' ' + c.materials).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    var rc = $('resultCount');
    if (rc) rc.textContent = '共 ' + state.filtered.length + ' 条';
  }

  /* ---------- render: static parts ---------- */
  function renderSwitch() {
    var nav = $('projSwitch');
    nav.innerHTML = '';
    DATA.projects.forEach(function (p) {
      var b = document.createElement('button');
      b.type = 'button';
      var s = SHORT[p.key] || (p.fileName ? { name: '我的文件', sub: p.fileName } : { name: p.key, sub: '' });
      b.innerHTML = esc(s.name) + '<small>' + esc(s.sub) + ' · ' + p.clauses.length + ' 条</small>';
      if (p.key === state.proj) b.classList.add('active');
      b.setAttribute('aria-pressed', p.key === state.proj ? 'true' : 'false');
      b.addEventListener('click', function () { switchProject(p.key); });
      nav.appendChild(b);
    });
  }

  function renderInfo() {
    var p = project();
    $('projTitle').textContent = p.title;
    var meta = $('projMeta');
    meta.innerHTML = '';
    (p.metaItems || []).forEach(function (m) {
      var s = document.createElement('span');
      s.textContent = m;
      meta.appendChild(s);
    });
    $('printTitle').textContent = p.title + ' —— 条款自查表';
    $('printMeta').textContent = p.meta;
    var ol = $('actionsList');
    ol.innerHTML = '';
    (p.actions || []).forEach(function (a) {
      var li = document.createElement('li');
      li.textContent = a;
      ol.appendChild(li);
    });
    var ab = $('actionsBlock');
    if (ab) ab.style.display = (p.actions && p.actions.length) ? '' : 'none';
    var sn = $('sourceNote');
    if (sn) sn.textContent = p.fileName
      ? '数据来源：由 AI 网关从《' + p.fileName + '》抽取，共 ' + p.clauses.length + ' 条；请逐条核对原文。'
      : '数据来源：由百度搭子从两份政府采购招标文件中自动抽取，共 184 条。';
  }

  function counts() {
    var p = project();
    var c = { all: p.clauses.length, red: 0, yellow: 0, green: 0, hr: 0 };
    p.clauses.forEach(function (x) {
      c[x.risk]++;
      if (x.hr) c.hr++;
    });
    return c;
  }

  function renderStats() {
    var c = counts();
    var defs = [
      { k: 'all', lbl: '总条数', accent: '#1F5FA8', bg: '#EEF4FE' },
      { k: 'red', lbl: '红线 · 废标级', accent: '#C0392B', bg: '#FBEFED' },
      { k: 'yellow', lbl: '黄线 · 需澄清', accent: '#B7791F', bg: '#FBF3E2' },
      { k: 'green', lbl: '绿线 · 加分项', accent: '#2E7D32', bg: '#EBF4EC' },
      { k: 'hr', lbl: '需人工确认', accent: '#4C5F76', bg: '#F1F5F9' }
    ];
    var box = $('stats');
    box.innerHTML = '';
    defs.forEach(function (d) {
      var el = document.createElement('div');
      el.className = 'stat' + (state.filter === d.k ? ' active' : '');
      el.style.setProperty('--accent', d.accent);
      el.style.setProperty('--accent-bg', d.bg);
      el.innerHTML = '<div class="num">' + c[d.k] + '</div><div class="label">' + d.lbl + '</div>';
      el.title = '点击按此筛选';
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-pressed', state.filter === d.k ? 'true' : 'false');
      el.setAttribute('aria-label', d.lbl + ' ' + c[d.k] + ' 条，点击筛选');
      el.addEventListener('click', function () { setFilter(d.k); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilter(d.k); }
      });
      box.appendChild(el);
    });
  }

  function renderTabs() {
    var c = counts();
    var defs = [
      { k: 'all', lbl: '全部' }, { k: 'red', lbl: '红线' },
      { k: 'yellow', lbl: '黄线' }, { k: 'green', lbl: '绿线' },
      { k: 'hr', lbl: '需人工确认' }
    ];
    var box = $('filterTabs');
    box.innerHTML = '';
    defs.forEach(function (d) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = state.filter === d.k ? 'active' : '';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.filter === d.k ? 'true' : 'false');
      b.innerHTML = esc(d.lbl) + '<span class="pill-count">' + c[d.k] + '</span>';
      b.addEventListener('click', function () { setFilter(d.k); });
      box.appendChild(b);
    });
  }

  function renderProgress() {
    var p = project();
    var set = checked[state.proj] || {};
    var done = p.clauses.filter(function (c) { return !!set[c.id]; }).length;
    $('doneCount').textContent = done;
    $('totalCount').textContent = p.clauses.length;
    $('progressFill').style.width =
      (p.clauses.length ? (done / p.clauses.length * 100) : 0) + '%';
  }

  /* ---------- render: cards (lazy chunks) ---------- */
  function cardHTML(c) {
    var set = checked[state.proj] || {};
    var done = !!set[c.id];
    var badges = '<span class="badge risk ' + c.risk + '">' + RISK_CN[c.risk] + '</span>';
    if (c.substantive) badges += '<span class="badge subst" title="判定标记，非原文符号">实质性</span>';
    if (c.hr) badges += '<span class="badge hr">需人工确认</span>';
    var av = assessBadges[c.id];
    if (av === 'unmet') badges += '<span class="badge assess-fail">体检不通过</span>';
    else if (av === 'met') badges += '<span class="badge assess-pass">体检通过</span>';
    var note = c.note ? '<p class="note">说明：' + esc(c.note) + '</p>' : '';
    var open = state.expandAll ? ' open' : '';
    var chev = '<svg class="ic chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    return '<article class="card' + (done ? ' done' : '') + '" data-id="' + esc(c.id) + '" data-risk="' + c.risk + '">' +
      '<div class="card-head">' +
      '<label class="check-wrap" title="勾选表示已自查完成">' +
      '<input type="checkbox" class="clause-check" data-id="' + esc(c.id) + '"' + (done ? ' checked' : '') + ' aria-label="勾选 ' + esc(c.id) + '">' +
      '<span class="checkmark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg></span>' +
      '</label>' +
      '<div class="card-titles">' +
      '<div class="card-meta"><span class="code">' + esc(c.id) + '</span>' + badges + '</div>' +
      '<p class="requirement">' + esc(c.requirement) + '</p>' +
      '</div></div>' +
      '<div class="card-info">' +
      '<span class="info-item"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg><b>需备材料</b><span>' + esc(c.materials) + '</span></span>' +
      '<span class="info-item"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg><b>出处</b><span>' + esc(c.locator) + '</span></span>' +
      '</div>' +
      '<details class="quote"' + open + '><summary>' + chev + '原文引用</summary><div class="detail-body"><blockquote>' + esc(c.quote) + '</blockquote></div></details>' +
      '<details class="basis"' + open + '><summary>' + chev + '判定依据</summary><div class="detail-body"><p class="basis-text">' + esc(c.basis) + '</p>' + note + '</div></details>' +
      '</article>';
  }

  function renderChunk() {
    var list = $('list');
    var end = Math.min(state.rendered + CHUNK, state.filtered.length);
    if (state.rendered >= state.filtered.length) return;
    var html = '';
    for (var i = state.rendered; i < end; i++) html += cardHTML(state.filtered[i]);
    list.insertAdjacentHTML('beforeend', html);
    state.rendered = end;
    $('emptyState').hidden = state.filtered.length > 0;
  }

  function renderList() {
    applyFilter();
    state.rendered = 0;
    $('list').innerHTML = '';
    renderChunk();
    $('emptyState').hidden = state.filtered.length > 0;
  }

  function setupObserver() {
    if (!('IntersectionObserver' in window)) {
      // 兜底：一次性渲染其余
      while (state.rendered < state.filtered.length) renderChunk();
      return;
    }
    if (observer) observer.disconnect();
    observer = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) renderChunk();
    }, { rootMargin: '600px 0px' });
    observer.observe($('sentinel'));
  }

  /* ---------- interactions ---------- */
  function setFilter(f) {
    state.filter = f;
    renderStats(); renderTabs(); renderList();
  }

  function switchProject(key) {
    if (state.proj === key) return;
    state.proj = key;
    lsSet(LS_PROJ, key);
    state.filter = 'all';
    state.q = '';
    $('searchInput').value = '';
    resetAssessView();
    renderSwitch(); renderInfo(); renderStats(); renderTabs();
    renderProgress(); renderList();
    window.scrollTo({ top: 0 });
  }

  function onListChange(e) {
    var t = e.target;
    if (t.tagName !== 'INPUT' || t.type !== 'checkbox') return;
    var id = t.getAttribute('data-id');
    var set = checked[state.proj] || (checked[state.proj] = {});
    if (t.checked) set[id] = true; else delete set[id];
    saveChecked(state.proj);
    var card = t.closest('.card');
    if (card) card.classList.toggle('done', t.checked);
    renderProgress();
  }

  function clearChecks() {
    var p = project();
    var set = checked[state.proj] || {};
    var n = Object.keys(set).length;
    if (!n) { toast('当前项目没有已勾选的条款'); return; }
    if (!window.confirm('确定清空「' + ((SHORT[state.proj] || {}).name || project().title) + '」的 ' + n + ' 条勾选记录？')) return;
    checked[state.proj] = {};
    saveChecked(state.proj);
    document.querySelectorAll('#list input[type=checkbox]').forEach(function (cb) {
      cb.checked = false;
      var card = cb.closest('.card');
      if (card) card.classList.remove('done');
    });
    renderProgress();
    toast('已清空本项目勾选');
  }

  function toggleExpand() {
    state.expandAll = !state.expandAll;
    document.querySelectorAll('#list details').forEach(function (d) {
      d.open = state.expandAll;
    });
    $('btnExpand').textContent = state.expandAll ? '收起全部引用' : '展开全部引用';
  }

  /* ---------- exports ---------- */
  function exportRows() {
    var set = checked[state.proj] || {};
    return state.filtered.map(function (c) {
      return {
        id: c.id, risk: RISK_CN[c.risk], substantive: c.substantive,
        hr: c.hr, checked: !!set[c.id],
        requirement: c.requirement, materials: c.materials,
        locator: c.locator, page: null, quote: c.quote, basis: c.basis, note: c.note || ''
      };
    });
  }

  function exportJSON() {
    var p = project();
    var payload = {
      app: DATA.app.name, project: p.title, exportedAt: new Date().toISOString(),
      fileName: p.fileName || null, generatedAt: new Date().toISOString(),
      filter: state.filter, query: state.q, count: state.filtered.length,
      clauses: exportRows()
    };
    download('标前自查_' + state.proj + '_' + state.filtered.length + '条.json',
      JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    toast('已导出 JSON（当前筛选 ' + state.filtered.length + ' 条）');
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function exportCSV() {
    var head = ['编号', '风险', '实质性', '需人工确认', '已勾选', '条款要求', '需备材料',
      '章节出处', '出处页', '原文引用', '判定依据', '说明'];
    var lines = [head.map(csvCell).join(',')];
    exportRows().forEach(function (r) {
      lines.push([r.id, r.risk, r.substantive ? '是' : '否', r.hr ? '是' : '否',
        r.checked ? '是' : '否', r.requirement, r.materials, r.locator, 'null',
        r.quote, r.basis, r.note].map(csvCell).join(','));
    });
    download('标前自查_' + state.proj + '_' + state.filtered.length + '条.csv',
      '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast('已导出 CSV（当前筛选 ' + state.filtered.length + ' 条）');
  }

  function buildMarkdown() {
    var p = project();
    var set = checked[state.proj] || {};
    var out = ['# ' + p.title + ' —— 自查清单', '',
      '> ' + DATA.app.disclaimer, '',
      '共 ' + state.filtered.length + ' 条（当前筛选）。', ''];
    state.filtered.forEach(function (c) {
      var tags = [RISK_CN[c.risk]];
      if (c.substantive) tags.push('实质性');
      if (c.hr) tags.push('需人工确认');
      out.push('- [' + (set[c.id] ? 'x' : ' ') + '] **' + c.id + '**（' + tags.join('·') + '）' + c.requirement);
      out.push('  - 需备材料：' + c.materials);
      out.push('  - 出处：' + c.locator);
      out.push('  - 原文：' + c.quote);
    });
    return out.join('\n');
  }

  function copyMarkdown() {
    var md = buildMarkdown();
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = md;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) toast('已复制 Markdown 清单（' + state.filtered.length + ' 条）');
      else { download('标前自查_' + state.proj + '.md', md, 'text/markdown;charset=utf-8'); toast('复制受限，已改为下载 .md 文件'); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(md).then(function () {
        toast('已复制 Markdown 清单（' + state.filtered.length + ' 条）');
      }, fallback);
    } else fallback();
  }

  /* ---------- print ---------- */
  var printSnapshot = null;
  function beforePrint() {
    printSnapshot = [];
    document.querySelectorAll('#list details').forEach(function (d) {
      printSnapshot.push(d.open);
      d.open = true;
    });
  }
  function afterPrint() {
    if (!printSnapshot) return;
    var ds = document.querySelectorAll('#list details');
    ds.forEach(function (d, i) {
      d.open = state.expandAll ? true : (printSnapshot[i] || false);
    });
    printSnapshot = null;
  }

  /* ---------- upload / AI extract ---------- */
  var UP_KEYWORDS = ('资格 资质 业绩 注册资本 证书 建造师 安全生产许可证 社保 财务 信用 失信 联合体 分包 ' +
    '投标保证金 最高投标限价 招标控制价 投标有效期 工期 质保 缺陷责任期 付款 签字 盖章 签章 密封 正本 副本 ' +
    '份数 装订 上传 开标 解密 截止时间 否决 无效 废标 不予受理 实质性 ★ ▲ 承诺函 原件 扫描件 联合体协议 ' +
    '算术错误 备选方案').split(/\s+/);
  var UP_HEAD = /^(第[一二三四五六七八九十百\d]+[章节卷部分]|[一二三四五六七八九十]+、|（[一二三四五六七八九十\d]+）|\d+(\.\d+)+[、.．\s]|附件\s*\d)/;
  var UP_RISK = ['否决', '无效', '废标', '取消资格', '不予受理', '不得参加', '实质性', '★', '▲'];
  var UP_MAX = 60000;
  var FC_CN = { void_bid: '废标', score_deduction: '扣分', clarification: '需澄清', none: '未写明后果' };
  var uploadSeq = 0;
  var upMode = 'ai';        // 'ai' | 'local'
  var maskMaps = {};        // projKey -> { placeholder: original }
  var pendingSend = null;   // 待确认发送的脱敏 payload
  var assessBadges = {};    // clause_id -> 体检 verdict（用于卡片徽章）
  var assessAssumptions = [];
  var assessProfile = null;
  var lastAssess = null;
  var ASSESS_MATERIALS = ['营业执照', '资质证书', '安全生产许可证', '信用承诺函', '财务状况', '社保证明', '业绩证明', '联合体协议'];
  var EXAMPLE_PROFILE = {
    qual: '市政公用工程施工总承包 三级', cert: '市政二级建造师、B证',
    perfCount: 1, perfNote: '近3年完成1项类似市政供水工程', price: 14000000,
    materials: ['营业执照', '资质证书', '安全生产许可证', '财务状况', '社保证明', '业绩证明'],
    matOther: '', extra: ''
  };
  var WHAT_IFS = [
    { label: '补齐全部材料', assumption: '假设已补齐全部要求材料（含投标保证金企业信用承诺函、信用承诺函等所有承诺函与证明）' },
    { label: '报价降到限价内', assumption: '假设拟投标报价已降至最高投标限价以内' },
    { label: '换有对应证书的项目经理', assumption: '假设已更换为具备招标要求对应证书的项目经理与安全员' },
    { label: '组成联合体', assumption: '假设已按要求组成联合体并签订联合体协议，牵头人符合规定' }
  ];

  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = function () { rej(new Error('本地解析库加载失败：' + src)); };
      document.head.appendChild(s);
    });
  }

  async function parseDocx(buf) {
    if (!window.JSZip) await loadScript('vendor/jszip.min.js');
    var zip = await window.JSZip.loadAsync(buf);
    var f = zip.file('word/document.xml');
    if (!f) throw new Error('docx 缺少 word/document.xml，可能不是标准 Word 文件');
    var xml = await f.async('string');
    var doc = new DOMParser().parseFromString(xml, 'application/xml');
    var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    var ps = doc.getElementsByTagNameNS(W, 'p');
    var lines = [];
    for (var i = 0; i < ps.length; i++) {
      var ts = ps[i].getElementsByTagNameNS(W, 't');
      var t = '';
      for (var j = 0; j < ts.length; j++) t += ts[j].textContent || '';
      t = t.trim();
      if (t) lines.push(t);
    }
    return lines.join('\n');
  }

  async function parsePdf(buf) {
    if (!window.pdfjsLib) await loadScript('vendor/pdf.min.js');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    var pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    var out = [];
    for (var i = 1; i <= pdf.numPages; i++) {
      var page = await pdf.getPage(i);
      var tc = await page.getTextContent();
      var line = '';
      tc.items.forEach(function (it) {
        line += it.str;
        if (it.hasEOL) { if (line.trim()) out.push(line.trim()); line = ''; }
      });
      if (line.trim()) out.push(line.trim());
    }
    return out.join('\n');
  }

  /* 客户端候选筛选：与服务端同规则（章节切分 + 关键词 + 去重 + 风险优先） */
  function pickClient(text) {
    var lines = String(text).split(/\r?\n/);
    var out = [], seen = {}, sec = '';
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) continue;
      if (UP_HEAD.test(t) && t.length <= 60) { sec = t; continue; }
      if (t.length < 8) continue;
      var hit = false;
      for (var k = 0; k < UP_KEYWORDS.length; k++) { if (t.indexOf(UP_KEYWORDS[k]) !== -1) { hit = true; break; } }
      if (!hit || seen[t]) continue;
      seen[t] = 1;
      var pri = 0;
      for (var r = 0; r < UP_RISK.length; r++) { if (t.indexOf(UP_RISK[r]) !== -1) pri++; }
      out.push({ sec: sec, t: t, pri: pri });
    }
    return out;
  }

  function buildPayload(cands) {
    var ordered = cands.slice().sort(function (a, b) { return (b.pri > 0 ? 1 : 0) - (a.pri > 0 ? 1 : 0); });
    var parts = [], len = 0, lastSec = null, truncated = false;
    for (var i = 0; i < ordered.length; i++) {
      var c = ordered[i];
      var head = (c.sec && c.sec !== lastSec) ? '【章节：' + c.sec + '】\n' : '';
      var piece = head + c.t + '\n';
      if (len + piece.length > UP_MAX) { truncated = true; continue; }
      if (head) lastSec = c.sec;
      parts.push(piece);
      len += piece.length;
    }
    return { text: parts.join(''), truncated: truncated, count: parts.length };
  }

  /* ---------- 脱敏（仅 AI 精析路径，全部在本地完成；金额不脱敏） ---------- */
  function desensitize(text) {
    var map = {}, rev = {}, counters = {}, count = 0;
    function mask(val, cat) {
      if (!val) return val;
      if (rev[val]) return rev[val];
      counters[cat] = (counters[cat] || 0) + 1;
      var ph = '[' + cat + counters[cat] + ']';
      map[ph] = val; rev[val] = ph; count++;
      return ph;
    }
    var s = String(text);
    s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, function (m) { return mask(m, '邮箱'); });
    s = s.replace(/(^|[^0-9A-Za-z])([0-9A-HJ-NPQRTUWXY]{18})(?![0-9A-Za-z])/g, function (m, p, code) { return p + mask(code, '信用代码'); });
    s = s.replace(/(^|[^0-9])(1[3-9]\d{9})(?![0-9])/g, function (m, p, num) { return p + mask(num, '电话'); });
    s = s.replace(/(^|[^0-9])(0\d{2,3}-?\d{7,8})(?![0-9])/g, function (m, p, num) { return p + mask(num, '电话'); });
    s = s.replace(/(^|[^0-9])(\d{16,19})(?![0-9])/g, function (m, p, num) { return p + mask(num, '账号'); });
    s = s.replace(/[一-龥A-Za-z0-9（）()·]{2,40}?(?:股份有限公司|有限责任公司|有限公司|设计院|研究院|中心)/g, function (m) { return mask(m, '公司名'); });
    s = s.replace(/(法定代表人|授权代表|项目经理|建造师|姓名)\s*[:：]\s*([一-龥]{2,4})/g, function (m, label, name) { return label + '：' + mask(name, '人名'); });
    return { text: s, map: map, count: count };
  }
  function restoreMasked(str, map) {
    var s = String(str == null ? '' : str);
    if (!map) return s;
    return s.replace(/\[(?:公司名|信用代码|人名|电话|邮箱|账号)\d+\]/g, function (ph) {
      return map[ph] != null ? map[ph] : ph;
    });
  }

  /* ---------- 本地初筛（不联网，复用 pickClient 规则） ---------- */
  function localRisk(t) {
    if (/★|▲|实质性/.test(t)) return 'red';
    for (var i = 0; i < UP_RISK.length; i++) { if (t.indexOf(UP_RISK[i]) !== -1) return 'red'; }
    if (/加分/.test(t)) return 'green';
    return 'yellow';
  }
  function addLocalProject(cands, filename) {
    uploadSeq++;
    var key = 'U' + uploadSeq;
    var ordered = cands.slice().sort(function (a, b) { return (b.pri > 0 ? 1 : 0) - (a.pri > 0 ? 1 : 0); });
    var clauses = ordered.map(function (c, i) {
      var id = key + '-' + String(i + 1);
      while (id.length < key.length + 4) id = key + '-0' + id.slice(key.length + 1);
      var risk = localRisk(c.t);
      return {
        id: id, risk: risk,
        substantive: /实质性|★|▲/.test(c.t),
        requirement: c.t,
        materials: '原文未指定',
        locator: c.sec || '未标注章节',
        quote: c.t,
        basis: '本地规则初筛（未调用 AI）：命中招标关键词，按后果词判定为' + RISK_CN[risk] + '；请逐条人工核对原文。',
        note: '', hr: true
      };
    });
    var c = { red: 0, yellow: 0, green: 0, hr: 0 };
    clauses.forEach(function (x) { c[x.risk]++; if (x.hr) c.hr++; });
    DATA.projects.push({
      key: key,
      title: '我的文件 · 本地初筛 · ' + filename,
      fileName: filename,
      generatedAt: new Date().toISOString(),
      local: true,
      meta: '本地初筛 · 未调用 AI · 请逐条人工核对',
      metaItems: ['本地初筛', '未调用 AI', '共 ' + clauses.length + ' 条',
        '红 ' + c.red + ' / 黄 ' + c.yellow + ' / 绿 ' + c.green, '需人工确认 ' + c.hr + ' 条'],
      actions: [],
      clauses: clauses
    });
    checked[key] = {};
    switchProject(key);
  }

  /* ---------- 清除本机数据（二次确认，不刷新页面） ---------- */
  function clearLocalData() {
    if (!window.confirm('确定清除本机数据？将清空所有勾选记录、上传生成的项目与脱敏映射。本机数据只存在你的浏览器里，不会上传到服务器。')) return;
    try {
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('bq.') === 0) keys.push(k);
      }
      keys.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) { /* 隐私模式静默 */ }
    DATA.projects = DATA.projects.filter(function (p) { return p.key === 'A' || p.key === 'B'; });
    checked = {};
    DATA.projects.forEach(function (p) { checked[p.key] = {}; });
    maskMaps = {};
    uploadSeq = 0;
    pendingSend = null;
    state.proj = 'A'; state.filter = 'all'; state.q = ''; state.expandAll = false;
    $('searchInput').value = '';
    $('btnExpand').textContent = '展开全部引用';
    renderSwitch(); renderInfo(); renderStats(); renderTabs(); renderProgress(); renderList();
    toast('已清除本机数据');
  }

  /* ---------- 发送前预览 ---------- */
  function showPreview(maskedText, count, sendChars) {
    $('upInputArea').hidden = true;
    $('upMode').hidden = true;
    $('upActions').hidden = true;
    $('upPreview').hidden = false;
    $('upPreviewSum').textContent = '即将发送的脱敏文本（约 ' + sendChars + ' 字，已隐藏 ' + count + ' 处敏感信息）';
    $('upPreviewText').textContent = maskedText;
  }
  function hidePreview() {
    var pv = $('upPreview'); if (pv) pv.hidden = true;
    var ia = $('upInputArea'); if (ia) ia.hidden = false;
    var um = $('upMode'); if (um) um.hidden = false;
    var ua = $('upActions'); if (ua) ua.hidden = false;
  }

  function setStep(n) {
    var lis = document.querySelectorAll('#upSteps li');
    lis.forEach(function (li, i) {
      li.classList.remove('active', 'done');
      if (i + 1 < n) li.classList.add('done');
      else if (i + 1 === n) li.classList.add('active');
    });
  }

  function upError(msg) {
    var box = $('upError');
    box.textContent = msg;
    box.hidden = false;
  }

  function mapClause(it, key, idx) {
    var note = [];
    if (it.acceptance_criteria) note.push(it.acceptance_criteria);
    if (it.threshold) note.push('阈值：' + it.threshold);
    if (it.deadline) note.push('时限：' + it.deadline);
    if (typeof it.confidence === 'number' && it.confidence < 0.6) note.push('模型置信度较低，请重点核对');
    var id = key + '-' + String(idx + 1);
    while (id.length < key.length + 4) id = key + '-0' + id.slice(key.length + 1);
    return {
      id: id,
      risk: it.risk_level || 'yellow',
      substantive: !!it.is_starred,
      requirement: it.requirement || '',
      materials: it.evidence_required || '原文未指定',
      locator: it.source_section || '未标注章节',
      quote: it.source_quote || '',
      basis: (FC_CN[it.fail_consequence] || it.fail_consequence || '') + (it.risk_reason ? '；' + it.risk_reason : ''),
      note: note.join('；'),
      hr: !!it.needs_human_review
    };
  }

  function addUploadedProject(res, filename, truncated, map) {
    uploadSeq++;
    var key = 'U' + uploadSeq;
    var clauses = res.clauses.map(function (it, i) { return mapClause(it, key, i); });
    var c = { red: 0, yellow: 0, green: 0, hr: 0 };
    clauses.forEach(function (x) { c[x.risk]++; if (x.hr) c.hr++; });
    var metaItems = ['AI 抽取', '共 ' + clauses.length + ' 条',
      '红 ' + c.red + ' / 黄 ' + c.yellow + ' / 绿 ' + c.green, '需人工确认 ' + c.hr + ' 条'];
    if (truncated) metaItems.push('候选已按风险优先截取至 6 万字符');
    DATA.projects.push({
      key: key,
      title: '我的文件 · ' + filename,
      fileName: filename,
      generatedAt: new Date().toISOString(),
      meta: '由 AI 从《' + filename + '》抽取，共 ' + clauses.length + ' 条；请逐条核对原文',
      metaItems: metaItems,
      actions: [],
      clauses: clauses
    });
    checked[key] = {};
    maskMaps[key] = map || {};
    switchProject(key);
  }

  function closeModal() { var m = $('uploadModal'); if (m) m.hidden = true; }

  async function readInput() {
    var fileInput = $('upFile');
    var file = fileInput.files && fileInput.files[0];
    var filename, text;
    setStep(1);
    if (file) {
      filename = file.name;
      var ext = (filename.split('.').pop() || '').toLowerCase();
      var buf = await file.arrayBuffer();
      if (ext === 'txt' || ext === 'md') text = new TextDecoder('utf-8').decode(buf);
      else if (ext === 'docx') text = await parseDocx(buf);
      else if (ext === 'pdf') text = await parsePdf(buf);
      else throw new Error('不支持的格式 .' + ext + '，请直接粘贴文本');
    } else {
      text = $('upPaste').value || '';
      filename = '粘贴文本';
    }
    if (!text.trim()) throw new Error('文件为空或粘贴内容为空');
    return { text: text, filename: filename, isFile: !!file };
  }

  /* 本地初筛：完全在浏览器内，不发任何网络请求 */
  async function runLocalScreening() {
    var errBox = $('upError'); errBox.hidden = true; errBox.textContent = '';
    try {
      var inp = await readInput();
      setStep(2);
      var cands = pickClient(inp.text);
      if (!cands.length) throw new Error('未筛出候选条款，请粘贴含资格/保证金/否决等关键内容的章节');
      setStep(4);
      addLocalProject(cands, inp.filename);
      setStep(5);
      setTimeout(closeModal, 500);
      toast('本地初筛完成：' + cands.length + ' 条（未调用 AI，请逐条人工核对）');
    } catch (e) {
      upError(String(e && e.message || e));
    }
  }

  /* AI 精析：准备脱敏 payload 并显示预览，不点确认绝不发请求 */
  async function prepareAI() {
    var errBox = $('upError'); errBox.hidden = true; errBox.textContent = '';
    try {
      var inp = await readInput();
      setStep(2);
      var cands = pickClient(inp.text);
      if (!cands.length) throw new Error('未筛出候选条款，请粘贴含资格/保证金/否决等关键内容的章节');
      var payload = buildPayload(cands);
      var masked = desensitize(payload.text);
      pendingSend = {
        text: masked.text, map: masked.map, count: masked.count,
        filename: inp.filename,
        sendFilename: inp.isFile ? '招标文件（已脱敏）' : '粘贴文本',
        truncated: payload.truncated
      };
      showPreview(masked.text, masked.count, masked.text.length);
    } catch (e) {
      var msg = String(e && e.message || e);
      if (location.protocol === 'file:' && /fetch|network|load/i.test(msg)) {
        msg = '当前为本地 file:// 模式，无法调用 AI 接口；请部署后使用，或直接浏览预置项目。';
      }
      upError(msg);
    }
  }

  /* 确认发送：调 SCF，返回后本地还原脱敏占位符 */
  async function doSend() {
    if (!pendingSend) return;
    var p = pendingSend;
    var errBox = $('upError'); errBox.hidden = true; errBox.textContent = '';
    $('upPreview').hidden = true;
    setStep(3);
    try {
      var res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: p.text, filename: p.sendFilename })
      });
      var data = await res.json().catch(function () { return null; });
      if (!res.ok || !data || !data.ok) {
        var d = data && data.detail ? data.detail : ('HTTP ' + res.status);
        throw new Error((data && data.error ? data.error + '：' : '') + d);
      }
      data.clauses = (data.clauses || []).map(function (it) {
        var o = {};
        Object.keys(it).forEach(function (k) {
          o[k] = typeof it[k] === 'string' ? restoreMasked(it[k], p.map) : it[k];
        });
        return o;
      });
      setStep(4);
      addUploadedProject(data, p.filename, p.truncated, p.map);
      setStep(5);
      pendingSend = null;
      setTimeout(closeModal, 500);
      toast('已生成自查表：' + data.clauseCount + ' 条' +
        (data.warnings && data.warnings.length ? '（' + data.warnings.length + ' 条提示）' : ''));
    } catch (e) {
      var msg = String(e && e.message || e);
      if (location.protocol === 'file:' && /fetch|network|load/i.test(msg)) {
        msg = '当前为本地 file:// 模式，无法调用 AI 接口；请部署后使用，或直接浏览预置项目。';
      }
      if (navigator.onLine === false) {
        msg = '当前离线，AI 抽取需要联网；预置条款仍可浏览';
      }
      upError(msg);
      hidePreview();
      pendingSend = null;
    }
  }

  function onExtractClick() {
    if (upMode === 'local') runLocalScreening();
    else prepareAI();
  }

  function wireUpload() {
    var btn = $('btnUpload'), modal = $('uploadModal');
    if (!btn || !modal) return;
    var dz = $('dropZone'), fi = $('upFile'), fn = $('upFileName');
    function showFile(f) {
      if (!fn) return;
      if (f) { fn.textContent = '已选择：' + f.name; fn.hidden = false; }
      else { fn.textContent = ''; fn.hidden = true; }
    }
    function setMode(m) {
      upMode = m;
      $('modeAi').classList.toggle('active', m === 'ai');
      $('modeLocal').classList.toggle('active', m === 'local');
      $('modeAi').setAttribute('aria-checked', String(m === 'ai'));
      $('modeLocal').setAttribute('aria-checked', String(m === 'local'));
      $('btnExtract').textContent = m === 'local' ? '开始本地初筛' : '开始抽取';
      $('upPrivacyText').textContent = m === 'local'
        ? '本地初筛完全在浏览器内完成，不发送任何网络请求，断网也可用；结果请逐条人工核对。'
        : '文本经本地脱敏后发送到 AI 网关用于抽取；发送前会显示脱敏预览，需你确认。请勿上传含个人敏感信息的文件。';
      pendingSend = null;
      hidePreview();
    }
    btn.addEventListener('click', function () {
      modal.hidden = false;
      setStep(0);
      pendingSend = null;
      hidePreview();
      var eb = $('upError'); eb.hidden = true; eb.textContent = '';
    });
    $('btnCloseUpload').addEventListener('click', closeModal);
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    $('btnExtract').addEventListener('click', onExtractClick);
    $('modeAi').addEventListener('click', function () { setMode('ai'); });
    $('modeLocal').addEventListener('click', function () { setMode('local'); });
    $('btnConfirmSend').addEventListener('click', doSend);
    $('btnCancelSend').addEventListener('click', function () { pendingSend = null; hidePreview(); setStep(0); });
    fi.addEventListener('change', function () {
      var f = this.files && this.files[0];
      showFile(f);
      if (f) $('upPaste').value = '';
    });
    $('upPaste').addEventListener('input', function () {
      if (this.value) { fi.value = ''; showFile(null); }
    });
    if (dz) {
      dz.addEventListener('click', function () { fi.click(); });
      dz.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); }
      });
      ['dragenter', 'dragover'].forEach(function (ev) {
        dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('dragover'); });
      });
      ['dragleave', 'drop'].forEach(function (ev) {
        dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('dragover'); });
      });
      dz.addEventListener('drop', function (e) {
        var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) { fi.files = e.dataTransfer.files; showFile(f); $('upPaste').value = ''; }
      });
    }
    setMode('ai');
  }

  function wireExportMenu() {
    var wrap = $('exportMenu'), btn = $('btnExportMenu'), list = $('exportMenuList');
    if (!wrap || !btn || !list) return;
    function close() { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var willOpen = list.hidden;
      list.hidden = !willOpen;
      btn.setAttribute('aria-expanded', String(willOpen));
    });
    list.addEventListener('click', function () { close(); });
    document.addEventListener('click', function (e) { if (!wrap.contains(e.target)) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  }

  /* ---------- 投标体检（action=assess） ---------- */
  function findClause(id) {
    var cs = project().clauses;
    for (var i = 0; i < cs.length; i++) { if (cs[i].id === id) return cs[i]; }
    return null;
  }
  function collectForm() {
    var mats = [];
    document.querySelectorAll('#afMats input[type=checkbox]').forEach(function (cb) { if (cb.checked) mats.push(cb.value); });
    return {
      qual: $('afQual').value.trim(), cert: $('afCert').value.trim(),
      perfCount: Number($('afPerfCount').value) || 0, perfNote: $('afPerfNote').value.trim(),
      price: Number($('afPrice').value) || 0, materials: mats,
      matOther: $('afMatOther').value.trim(), extra: $('afExtra').value.trim()
    };
  }
  function fillForm(p) {
    $('afQual').value = p.qual || '';
    $('afCert').value = p.cert || '';
    $('afPerfCount').value = p.perfCount != null ? p.perfCount : '';
    $('afPerfNote').value = p.perfNote || '';
    $('afPrice').value = p.price != null ? p.price : '';
    document.querySelectorAll('#afMats input[type=checkbox]').forEach(function (cb) { cb.checked = (p.materials || []).indexOf(cb.value) !== -1; });
    $('afMatOther').value = p.matOther || '';
    $('afExtra').value = p.extra || '';
  }
  function openAssessForm(p) {
    if (p) fillForm(p);
    var eb = $('assessError'); eb.hidden = true; eb.textContent = '';
    $('assessModal').hidden = false;
  }
  function resetAssessView() {
    assessBadges = {}; lastAssess = null; assessAssumptions = [];
    var r = $('assessResult'); if (r) r.hidden = true;
    renderWhatIfChips();
  }
  function setAssessLoading(on) {
    var b = $('btnAssessRun');
    if (b) { b.disabled = on; b.textContent = on ? '体检中…' : '开始体检'; }
    var rt = $('btnAssessRetry'); if (rt) rt.disabled = on;
    document.querySelectorAll('#whatIfChips button').forEach(function (x) { x.disabled = on; });
  }
  function renderWhatIfChips() {
    var box = $('whatIfChips'); if (!box) return;
    box.innerHTML = '';
    WHAT_IFS.forEach(function (w, idx) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = w.label;
      if (assessAssumptions.indexOf(w.assumption) !== -1) b.classList.add('on');
      b.addEventListener('click', function () {
        var i = assessAssumptions.indexOf(w.assumption);
        if (i === -1) assessAssumptions.push(w.assumption); else assessAssumptions.splice(i, 1);
        renderWhatIfChips();
        runAssess();
      });
      box.appendChild(b);
    });
  }
  function scrollToClause(id) {
    state.filter = 'all'; state.q = ''; $('searchInput').value = '';
    renderStats(); renderTabs(); renderList();
    var guard = 0;
    while (!document.querySelector('#list .card[data-id="' + id + '"]') && state.rendered < state.filtered.length && guard < 60) { renderChunk(); guard++; }
    var card = document.querySelector('#list .card[data-id="' + id + '"]');
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('highlight');
      setTimeout(function () { card.classList.remove('highlight'); }, 2200);
    }
  }
  var VERDICT_LABEL = { pass: '初判通过', conditional: '初判有条件通过', fail: '初判未通过', unknown: '初判不明' };
  function renderAssessResult(data) {
    var prev = lastAssess;
    var items = data.items || [];
    var unmet = items.filter(function (i) { return i.verdict === 'unmet'; }).length;
    var manual = items.filter(function (i) { return i.verdict === 'manual' || i.verdict === 'unknown'; }).length;
    assessBadges = {};
    items.forEach(function (i) { assessBadges[i.clause_id] = i.verdict; });
    renderList();
    $('verdictCard').className = 'verdict-card v-' + data.verdict;
    $('verdictBadge').textContent = VERDICT_LABEL[data.verdict] || data.verdict;
    $('verdictCount').textContent = '体检 ' + (data.assessedCount || items.length) + ' 条 · 不通过 ' + unmet + ' · 待核 ' + manual;
    $('verdictSummary').textContent = data.summary || '';
    var SL = { pass: '通过', fail: '未过', manual: '待人工', na: '不适用' };
    var sb = $('assessStages'); sb.innerHTML = '';
    (data.stages || []).forEach(function (s) {
      var d = document.createElement('div'); d.className = 'stage-card';
      d.innerHTML = '<div class="stage-name">' + esc(s.name) + '</div><span class="stage-status s-' + esc(s.status) + '">' + (SL[s.status] || esc(s.status)) + '</span><p class="stage-note">' + esc(s.note || '') + '</p>';
      sb.appendChild(d);
    });
    var gl = $('assessGaps'); gl.innerHTML = '';
    var gaps = items.filter(function (i) { return i.verdict !== 'met'; });
    var GL = { unmet: '不通过', manual: '待人工', unknown: '待核' };
    if (!gaps.length) gl.innerHTML = '<li class="gap-empty">未发现明显缺口（仍请逐条人工核对原文）。</li>';
    else gaps.forEach(function (i) {
      var c = findClause(i.clause_id);
      var li = document.createElement('li');
      li.innerHTML = '<div class="gap-head"><button type="button" class="gap-id" data-id="' + esc(i.clause_id) + '">' + esc(i.clause_id) + '</button><span class="gap-verdict ' + esc(i.verdict) + '">' + (GL[i.verdict] || esc(i.verdict)) + '</span></div>' +
        '<p class="gap-req">' + esc(c ? c.requirement : i.clause_id) + '</p>' +
        (i.gap ? '<p class="gap-line"><b>缺口：</b>' + esc(i.gap) + '</p>' : '') +
        (i.action ? '<p class="gap-line"><b>建议：</b>' + esc(i.action) + '</p>' : '');
      gl.appendChild(li);
    });
    var fl = $('assessFix'); fl.innerHTML = '';
    var fixes = data.fix_plan || [];
    if (!fixes.length) fl.innerHTML = '<li>暂无补正建议。</li>';
    else fixes.forEach(function (f) {
      var li = document.createElement('li');
      li.innerHTML = '<span class="fix-change">' + esc(f.change) + '</span><span class="fix-effort">投入' + esc(f.effort) + '</span>' +
        (f.effect ? '<div class="gap-line">' + esc(f.effect) + '</div>' : '') +
        (f.clauses && f.clauses.length ? '<div class="fix-clauses">涉及：' + f.clauses.map(esc).join('、') + '</div>' : '');
      fl.appendChild(li);
    });
    renderWhatIfChips();
    var dl = $('assessDelta');
    if (prev) {
      dl.textContent = '相比上次：' + (VERDICT_LABEL[prev.verdict] || prev.verdict) + ' → ' + (VERDICT_LABEL[data.verdict] || data.verdict) +
        '，不通过 ' + prev.unmet + ' → ' + unmet + ' 项' + (unmet < prev.unmet ? '（有改善）' : unmet > prev.unmet ? '（风险增加）' : '');
      dl.hidden = false;
    } else dl.hidden = true;
    var wb = $('assessWarnings');
    if (data.warnings && data.warnings.length) { wb.textContent = '提示：' + data.warnings.join('；'); wb.hidden = false; } else wb.hidden = true;
    lastAssess = { verdict: data.verdict, unmet: unmet };
    $('assessResult').hidden = false;
    $('assessResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  /* 体检选条（与服务端同策略）：≤10 条，类别覆盖优先＋红→黄→绿补齐；
     前端先裁剪可减小请求体，且在服务端旧版未更新时也能稳定体检 */
  var ASSESS_GROUPS = [
    { k: 'price', re: /报价|最高投标限价|招标控制价|限价/ },
    { k: 'bond', re: /承诺函|保证金|担保/ },
    { k: 'qual', re: /资质|总承包|资质等级/ },
    { k: 'person', re: /项目经理|建造师|安全员|B证|安全生产考核/ },
    { k: 'perf', re: /业绩|类似工程|类似项目/ },
    { k: 'time', re: /投标有效期|工期|日历天|竣工/ },
    { k: 'joint', re: /联合体/ },
    { k: 'credit', re: /营业执照|信用|社保|财务|失信/ }
  ];
  function pickAssessClauses(list, profile) {
    var MAX = 10;
    var w = { red: 0, yellow: 1, green: 2 };
    var rw = function (c) { return w[c.risk] == null ? 3 : w[c.risk]; };
    var txt = function (c) { return [c.requirement, c.materials, c.quote, c.locator].join('\n'); };
    var mats = ((profile && profile.materials) || []).join(' ');
    var boost = {};
    if (profile && Number(profile.price) > 0) boost.price = 2;
    if (!/承诺函|保证金/.test(mats)) boost.bond = 2;
    if (!(Number(profile && profile.perfCount) >= 2)) boost.perf = 1;
    if (!/资质/.test(mats)) boost.qual = 1;
    var groups = ASSESS_GROUPS.slice().sort(function (a, b) { return (boost[b.k] || 0) - (boost[a.k] || 0); });
    var picked = [], ids = {};
    groups.forEach(function (g) {
      if (picked.length >= MAX) return;
      var hit = list.filter(function (c) { return !ids[c.id] && g.re.test(txt(c)); }).sort(function (a, b) { return rw(a) - rw(b); })[0];
      if (hit) { ids[hit.id] = 1; picked.push(hit); }
    });
    list.slice().sort(function (a, b) { return rw(a) - rw(b); }).forEach(function (c) {
      if (picked.length < MAX && !ids[c.id]) { ids[c.id] = 1; picked.push(c); }
    });
    return picked;
  }
  async function runAssess() {
    var p = project();
    var profile = assessProfile || collectForm();
    setAssessLoading(true);
    try {
      var allClauses = p.clauses.map(function (c) { return { id: c.id, risk: c.risk, requirement: c.requirement, materials: c.materials, locator: c.locator, quote: c.quote }; });
      var clauses = pickAssessClauses(allClauses, profile);
      var trimmedCount = allClauses.length - clauses.length;
      var res = await fetch(API_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assess', profile: profile, clauses: clauses, project: { title: p.title, meta: p.meta }, assumptions: assessAssumptions })
      });
      var data = await res.json().catch(function () { return null; });
      if (!res.ok || !data || !data.ok) {
        var d = data && data.detail ? data.detail : ('HTTP ' + res.status);
        throw new Error((data && data.error ? data.error + '：' : '') + d);
      }
      if (trimmedCount > 0) {
        data.warnings = data.warnings || [];
        var note = '本次仅体检最高风险/最相关 ' + clauses.length + ' 条条款，其余需人工核对';
        if (!data.warnings.some(function (w) { return String(w).indexOf('仅体检') !== -1; })) data.warnings.unshift(note);
      }
      $('assessModal').hidden = true;
      renderAssessResult(data);
    } catch (e) {
      var msg = String(e && e.message || e);
      if (navigator.onLine === false) msg = '当前离线，投标体检需要联网；预置条款仍可浏览';
      if (!$('assessModal').hidden) { var eb = $('assessError'); eb.textContent = msg; eb.hidden = false; }
      else toast('体检失败：' + msg);
    } finally { setAssessLoading(false); }
  }
  function wireAssess() {
    var mats = $('afMats');
    if (mats) {
      mats.innerHTML = '';
      ASSESS_MATERIALS.forEach(function (m) {
        var lab = document.createElement('label');
        lab.innerHTML = '<input type="checkbox" value="' + esc(m) + '"> ' + esc(m);
        mats.appendChild(lab);
      });
    }
    $('btnAssess').addEventListener('click', function () { openAssessForm(assessProfile); });
    $('btnAssessExample').addEventListener('click', function () {
      if (state.proj !== 'A') switchProject('A');
      assessAssumptions = []; lastAssess = null; renderWhatIfChips();
      assessProfile = JSON.parse(JSON.stringify(EXAMPLE_PROFILE));
      openAssessForm(assessProfile);
    });
    $('btnAssessClose').addEventListener('click', function () { $('assessModal').hidden = true; });
    $('assessModal').addEventListener('click', function (e) { if (e.target === this) this.hidden = true; });
    $('btnAssessRun').addEventListener('click', function () {
      var p = collectForm();
      if (!p.qual && !p.cert && !p.price && !p.materials.length && !p.perfCount && !p.extra && !p.matOther) {
        var eb = $('assessError'); eb.textContent = '请至少填写一项企业条件'; eb.hidden = false; return;
      }
      assessProfile = p;
      runAssess();
    });
    $('btnAssessRetry').addEventListener('click', function () { openAssessForm(assessProfile); });
    $('assessGaps').addEventListener('click', function (e) {
      var b = e.target.closest('.gap-id');
      if (b) scrollToClause(b.getAttribute('data-id'));
    });
    renderWhatIfChips();
  }

  /* ---------- PWA ---------- */
  function initPWA() {
    // 注册 Service Worker：仅 http/https（file:// 不注册），失败静默不影响页面
    if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* 静默 */ });
    }
    // 「安装应用」按钮：仅在 beforeinstallprompt 触发时显示
    var deferredPrompt = null;
    var btnInstall = $('btnInstall');
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      if (btnInstall) btnInstall.hidden = false;
    });
    if (btnInstall) {
      btnInstall.addEventListener('click', function () {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        deferredPrompt.userChoice.finally(function () {
          deferredPrompt = null;
          btnInstall.hidden = true;
        });
      });
    }
    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      if (btnInstall) btnInstall.hidden = true;
    });
  }

  /* ---------- 品牌恢复：宿主平台可能覆盖 title/favicon，运行时恢复为自有品牌 ---------- */
  var BRAND_TITLE = '标前自查官 · 面向一人公司（OPC）的投标可行性 AI 预检与补正助手';
  var BRAND_ICON = 'icons/icon-192.png';
  function restoreBrand() {
    if (document.title !== BRAND_TITLE) document.title = BRAND_TITLE;
    var link = document.querySelector('link[rel="icon"]');
    if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
    if (link.getAttribute('href') !== BRAND_ICON) link.setAttribute('href', BRAND_ICON);
    var ati = document.querySelector('link[rel="apple-touch-icon"]');
    if (!ati) { ati = document.createElement('link'); ati.rel = 'apple-touch-icon'; document.head.appendChild(ati); }
    if (ati.getAttribute('href') !== BRAND_ICON) ati.setAttribute('href', BRAND_ICON);
  }
  function watchBrand() {
    restoreBrand();
    window.addEventListener('load', restoreBrand);
    try {
      var mo = new MutationObserver(function () { restoreBrand(); });
      mo.observe(document.head, { childList: true, subtree: true, characterData: true });
    } catch (e) { /* 静默 */ }
  }

  /* ---------- init ---------- */
  function init() {
    watchBrand();
    var saved = lsGet(LS_PROJ, DATA.projects[0].key);
    state.proj = DATA.projects.some(function (p) { return p.key === saved; })
      ? saved : DATA.projects[0].key;
    DATA.projects.forEach(function (p) { checked[p.key] = loadChecked(p.key); });

    $('substantiveNote').textContent = DATA.app.substantiveNote;
    $('pageNote').textContent = DATA.app.pageNote;

    renderSwitch(); renderInfo(); renderStats(); renderTabs();
    renderProgress(); renderList(); setupObserver();

    $('list').addEventListener('change', onListChange);
    $('clearChecks').addEventListener('click', clearChecks);
    $('btnExpand').addEventListener('click', toggleExpand);
    $('btnPrint').addEventListener('click', function () { window.print(); });
    $('btnJson').addEventListener('click', exportJSON);
    $('btnCsv').addEventListener('click', exportCSV);
    $('btnMd').addEventListener('click', copyMarkdown);
    $('btnClearData').addEventListener('click', clearLocalData);
    wireUpload();
    wireExportMenu();
    wireAssess();
    initPWA();
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);

    var debounce = null;
    $('searchInput').addEventListener('input', function (e) {
      clearTimeout(debounce);
      var v = e.target.value;
      debounce = setTimeout(function () {
        state.q = v;
        renderList();
      }, 150);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else init();
})();