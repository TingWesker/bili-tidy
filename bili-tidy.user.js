// ==UserScript==
// @name         B站关注整理 · 分批取关
// @namespace    https://github.com/TingWesker/bili-tidy
// @version      1.3.0
// @author       TingWesker
// @license      MIT
// @description  盘点并导出B站关注列表，按「保留名单」分批取消关注；页面原生按钮/接口两种模式，支持断点续跑与风控熔断。
// @match        https://space.bilibili.com/*/relation/follow*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  if (window.__BILI_TIDY__) return;
  window.__BILI_TIDY__ = true;

  // ======================= 常量 =======================
  const KEY = {
    snap: 'bili:tidy:v1:snapshot',
    keep: 'bili:tidy:v1:keep',
    rules: 'bili:tidy:v1:rules',
    targets: 'bili:tidy:v1:targets',
    run: 'bili:tidy:v1:run',
  };

  const PAGE_SIZE = 24;          // 关注页每页展示数量
  const CLICK_DELAY = [800, 1500]; // 页面点击间隔(毫秒)
  const API_DELAY = [1300, 2600];  // 接口请求间隔(毫秒)
  const API_BATCH = 20;            // 接口模式每 N 个长休一次
  const VERIFY_TEXT = '请输入您绑定的手机号码';

  const RULE_DEFAULT = {
    protectMutual: true,      // 保护互关
    protectSpecial: true,     // 保护特别关注
    protectOfficial: false,   // 保护认证账号
    protectRecentDays: 0,     // 保护最近 N 天内关注（0=不启用）
    keywords: '',             // 额外保留关键词，逗号分隔
    maxPerRun: 200,           // 单次「开始」最多取消多少个
    engine: 'dom',            // dom | api
  };

  // ======================= 小工具 =======================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = ([a, b]) => a + Math.floor(Math.random() * (b - a + 1));
  const isVisible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem(k);
        return v ? JSON.parse(v) : d;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
        return true;
      } catch (e) {
        console.warn('[B站整理] 本地存储写入失败', e);
        return false;
      }
    },
    del(k) {
      try { localStorage.removeItem(k); } catch (e) { /* ignore */ }
    },
  };

  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (sec) => {
    if (!sec) return '';
    const d = new Date(sec * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const getCookie = (name) => {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  };

  const currentMid = () => (location.pathname.match(/^\/(\d+)\/relation\/follow/) || [])[1] || null;

  const loadRules = () => ({ ...RULE_DEFAULT, ...store.get(KEY.rules, {}) });
  const loadRun = () => ({
    running: false, engine: 'dom', page: 1, pass: 1,
    success: 0, passClicks: 0, runStart: 0, startedAt: null,
    done: [], failed: [],
    ...store.get(KEY.run, {}),
  });

  const saveRun = (patch) => {
    const next = { ...loadRun(), ...patch };
    store.set(KEY.run, next);
    return next;
  };

  // ======================= 面板 UI =======================
  const panel = document.createElement('div');
  panel.style.cssText = [
    'position:fixed', 'right:18px', 'bottom:18px', 'z-index:2147483647',
    'width:322px', 'max-height:calc(100vh - 40px)', 'overflow:auto',
    'padding:14px 14px 12px', 'border-radius:12px',
    'background:rgba(22,24,28,.96)', 'color:#e8eaed',
    'font:12.5px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
    'box-shadow:0 10px 34px rgba(0,0,0,.45)', 'border:1px solid rgba(255,255,255,.08)',
  ].join(';');

  panel.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
      <div style="font-weight:700;font-size:14px">B站关注整理</div>
      <div>
        <span id="bt-min" style="cursor:pointer;opacity:.6;padding:0 6px" title="折叠">—</span>
      </div>
    </div>
    <div id="bt-body">
      <div id="bt-status" style="min-height:34px;margin-bottom:10px;color:#9aa0a6;word-break:break-all">读取中…</div>

      <div style="border-top:1px solid rgba(255,255,255,.08);padding-top:10px">
        <div style="color:#8ab4f8;margin-bottom:6px">① 盘点</div>
        <div style="display:flex;gap:8px">
          <button id="bt-scan" style="flex:1">盘点关注列表</button>
          <button id="bt-export" style="flex:1">导出 CSV</button>
        </div>
      </div>

      <div style="border-top:1px solid rgba(255,255,255,.08);padding-top:10px;margin-top:10px">
        <div style="color:#8ab4f8;margin-bottom:6px">② 保留名单</div>
        <input id="bt-file" type="file" accept=".csv,.txt" style="width:100%;margin-bottom:6px;font-size:11px">
        <div id="bt-keepinfo" style="color:#9aa0a6;margin-bottom:4px">未导入保留名单</div>
        <div id="bt-keepclear" style="color:#6b7280;cursor:pointer;text-decoration:underline;margin-bottom:6px">清空保留名单</div>
        <label style="display:block"><input id="bt-kw" type="text" placeholder="额外保留关键词，逗号分隔（可留空）" style="width:100%;box-sizing:border-box;margin:4px 0"></label>
        <label style="display:block"><input id="bt-mutual" type="checkbox"> 保护互关</label>
        <label style="display:block"><input id="bt-special" type="checkbox"> 保护特别关注</label>
        <label style="display:block"><input id="bt-official" type="checkbox"> 保护认证账号</label>
        <label style="display:block;margin-bottom:4px">
          保护最近 <input id="bt-days" type="number" min="0" max="3650" style="width:52px;margin:0 2px"> 天内关注（0=关闭）
        </label>
      </div>

      <div style="border-top:1px solid rgba(255,255,255,.08);padding-top:10px;margin-top:10px">
        <div style="color:#8ab4f8;margin-bottom:6px">③ 预览</div>
        <button id="bt-preview" style="width:100%">计算将取消的名单</button>
        <div id="bt-previewinfo" style="color:#9aa0a6;margin-top:6px;white-space:pre-wrap"></div>
      </div>

      <div style="border-top:1px solid rgba(255,255,255,.08);padding-top:10px;margin-top:10px">
        <div style="color:#8ab4f8;margin-bottom:6px">④ 执行</div>
        <label style="display:block;margin-bottom:4px">模式
          <select id="bt-engine" style="margin-left:4px">
            <option value="dom">页面点击（稳，推荐）</option>
            <option value="api">接口直调（快，易触发风控）</option>
          </select>
        </label>
        <label style="display:block;margin-bottom:8px">单次上限
          <input id="bt-cap" type="number" min="1" max="2000" style="width:64px;margin-left:4px"> 个
        </label>
        <div style="display:flex;gap:8px">
          <button id="bt-start" style="flex:1">开始</button>
          <button id="bt-stop" style="flex:1">停止</button>
        </div>
        <div id="bt-reset" style="margin-top:8px;color:#6b7280;cursor:pointer;text-decoration:underline">清空进度与名单（重来）</div>
      </div>
    </div>
  `;
  document.body.appendChild(panel);

  const $ = (id) => panel.querySelector('#' + id);
  const ui = {
    status: $('bt-status'), scan: $('bt-scan'), export: $('bt-export'),
    file: $('bt-file'), keepinfo: $('bt-keepinfo'), keepclear: $('bt-keepclear'), kw: $('bt-kw'),
    mutual: $('bt-mutual'), special: $('bt-special'), official: $('bt-official'), days: $('bt-days'),
    preview: $('bt-preview'), previewinfo: $('bt-previewinfo'),
    engine: $('bt-engine'), cap: $('bt-cap'), start: $('bt-start'), stop: $('bt-stop'), reset: $('bt-reset'),
    body: $('bt-body'), min: $('bt-min'),
  };

  // 面板基础样式
  panel.querySelectorAll('button').forEach((b) => {
    b.style.cssText = 'padding:6px 8px;border:1px solid rgba(255,255,255,.14);border-radius:7px;background:#2c3038;color:#e8eaed;cursor:pointer;font:inherit';
  });
  panel.querySelectorAll('input[type=text],input[type=number],select').forEach((el) => {
    el.style.cssText = 'background:#191c21;border:1px solid rgba(255,255,255,.14);border-radius:6px;color:#e8eaed;padding:3px 6px;font:inherit';
  });

  const setStatus = (text, color) => {
    ui.status.textContent = text;
    ui.status.style.color = color || '#9aa0a6';
    console.log('[B站关注整理]', text);
  };

  ui.min.addEventListener('click', () => {
    const hidden = ui.body.style.display === 'none';
    ui.body.style.display = hidden ? '' : 'none';
    ui.min.textContent = hidden ? '—' : '+';
  });

  // 规则表单 <-> 存储
  const syncFormFromRules = () => {
    const r = loadRules();
    ui.kw.value = r.keywords;
    ui.mutual.checked = r.protectMutual;
    ui.special.checked = r.protectSpecial;
    ui.official.checked = r.protectOfficial;
    ui.days.value = r.protectRecentDays;
    ui.engine.value = r.engine;
    ui.cap.value = r.maxPerRun;
  };

  const syncRulesFromForm = () => {
    const prev = loadRules();
    const next = {
      ...prev,
      keywords: ui.kw.value,
      protectMutual: ui.mutual.checked,
      protectSpecial: ui.special.checked,
      protectOfficial: ui.official.checked,
      protectRecentDays: Math.max(0, Number(ui.days.value) || 0),
      engine: ui.engine.value,
      maxPerRun: Math.min(2000, Math.max(1, Number(ui.cap.value) || 200)),
    };
    store.set(KEY.rules, next);
    return next;
  };

  panel.addEventListener('change', () => syncRulesFromForm());

  // ======================= 盘点：拉取关注列表 =======================
  const normalize = (it) => ({
    mid: String(it.mid),
    uname: it.uname || '',
    sign: it.sign || '',
    mtime: Number(it.mtime) || 0,
    mutual: Number(it.attribute) === 2,
    special: Number(it.special) === 1,
    officialType: Number(it.official_verify && it.official_verify.type),
    officialDesc: (it.official_verify && it.official_verify.desc) || '',
    tag: it.tag ? String(it.tag) : '',
  });

  async function fetchPage(pn, ps) {
    const mid = currentMid();
    if (!mid) throw new Error('当前不在个人空间关注页');
    const qs = new URLSearchParams({
      order: 'desc', order_type: '', vmid: mid,
      pn: String(pn), ps: String(ps),
      gaia_source: 'main_web', web_location: '333.1387',
    });
    const res = await fetch(`https://api.bilibili.com/x/relation/followings?${qs}`, { credentials: 'include' });
    const json = await res.json().catch(() => null);
    if (!json) throw new Error('接口返回无法解析');
    if (json.code !== 0) {
      const hint = {
        '-101': '账号未登录，请确认已登录',
        '-352': '触发风控，请过几小时再试',
        '-412': '请求被拦截（-412），请过几小时再试',
        '-111': 'CSRF 校验失败，刷新页面重试',
      }[String(json.code)] || json.message || '';
      throw new Error(`接口返回 ${json.code}：${hint}`);
    }
    return json.data || {};
  }

  async function fetchAll() {
    const seen = new Map();
    let total = 0;
    for (let pn = 1; pn <= 80; pn++) {
      const data = await fetchPage(pn, 50);
      total = Number(data.total) || total;
      const list = data.list || [];
      if (!list.length) break;
      list.map(normalize).forEach((u) => { if (u.mid) seen.set(u.mid, u); });
      setStatus(`盘点中… ${seen.size}/${total || '?'}`);
      if (total && seen.size >= total) break;
      await sleep(rand([300, 700]));
    }
    return { total: total || seen.size, list: [...seen.values()] };
  }

  const countOf = (list) => ({
    total: list.length,
    mutual: list.filter((u) => u.mutual).length,
    special: list.filter((u) => u.special).length,
    official: list.filter((u) => u.officialType >= 0).length,
    cancelled: list.filter((u) => (u.uname + u.sign).includes('账号已注销')).length,
    noSign: list.filter((u) => !u.sign.trim()).length,
  });

  ui.scan.addEventListener('click', async () => {
    ui.scan.disabled = true;
    try {
      const data = await fetchAll();
      const snapshot = { mid: currentMid(), ts: Date.now(), total: data.total, list: data.list };
      if (!store.set(KEY.snap, snapshot)) throw new Error('本地存储写入失败（可能是浏览器限制），无法保存盘点结果');
      const c = countOf(data.list);
      setStatus(
        `盘点完成：${c.total} 个\n互关 ${c.mutual} · 特别关注 ${c.special} · 认证 ${c.official}\n` +
        `已注销 ${c.cancelled} · 无签名 ${c.noSign}`,
        '#c8e6c9'
      );
      refreshKeepInfo();
    } catch (e) {
      setStatus(`盘点失败：${e.message}`, '#ff8a80');
    } finally {
      ui.scan.disabled = false;
    }
  });

  // ======================= 导出 CSV =======================
  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // 保存文本文件。
  // 注意：不要用 <a download> —— B站空间页有全局点击路由，会把 a 的点击当成站内跳转，
  // 结果页面被导航到一个坏 URL（表现为 ERR_CONNECTION_CLOSED）。
  // 这里优先走系统「另存为」对话框，退化时复制到剪贴板。
  async function saveTextFile(filename, text, mime) {
    const blob = new Blob(['\ufeff' + text], { type: (mime || 'text/csv') + ';charset=utf-8' });

    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: 'CSV 文件', accept: { 'text/csv': ['.csv'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return 'saved';
      } catch (e) {
        if (e && e.name === 'AbortError') return 'abort';
        console.warn('[B站关注整理] 另存为对话框不可用，改用剪贴板', e);
      }
    }

    try {
      await navigator.clipboard.writeText(text);
      setStatus(
        `浏览器不支持直接保存，已把内容复制到剪贴板。\n新建一个 .csv 文件粘贴保存即可（文件名建议：${filename}）。`,
        '#ffcc80'
      );
      return 'clipboard';
    } catch (e) {
      setStatus('保存失败：既打不开另存为对话框，也无法写剪贴板。\n请换 Chrome/Edge 再试。', '#ff8a80');
      return 'failed';
    }
  }

  ui.export.addEventListener('click', async () => {
    const snap = store.get(KEY.snap, null);
    if (!snap || !snap.list || !snap.list.length) {
      setStatus('还没有盘点数据，请先点「盘点关注列表」', '#ffcc80');
      return;
    }
    const header = ['mid', '昵称', '签名', '关注时间', '互关', '特别关注', '认证', '分组', '保留'];
    const lines = [header.join(',')];
    for (const u of snap.list) {
      lines.push([
        u.mid, u.uname, u.sign, fmtTime(u.mtime),
        u.mutual ? 1 : 0, u.special ? 1 : 0,
        u.officialType >= 0 ? 1 : 0, u.tag, '',
      ].map(csvCell).join(','));
    }
    const d = new Date();
    const name = `B站关注_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${snap.list.length}个.csv`;
    const result = await saveTextFile(name, lines.join('\r\n'));
    if (result === 'saved') {
      setStatus(`已保存 ${snap.list.length} 行。\n在表格里把要留下来的账号「保留」列填 1，再回来导入。`, '#c8e6c9');
    }
  });

  // ======================= 导入保留名单 =======================
  function parseCsv(text) {
    const rows = [];
    let row = [], field = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else { inQ = false; }
        } else { field += c; }
        continue;
      }
      if (c === '"') { inQ = true; }
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
      else if (c === '\r') { /* skip */ }
      else { field += c; }
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
  }

  const KEEP_TRUE = new Set(['1', 'y', 'yes', 'true', 'keep', '保留', '是', '√', 'TRUE']);

  // 关键词必须是「看起来像文字」的东西：过短的、含控制字符的、纯符号的一律丢掉。
  // 之前把二进制文件当文本读时，垃圾串里全是单字母/符号关键词，会把几乎所有人误判为"要保留"。
  function cleanKeyword(raw) {
    const s = String(raw).replace(/[\u0000-\u001f\u007f\uFFFD]/g, '').trim();
    if (s.length < 2 || s.length > 30) return '';
    if (!/[\u4e00-\u9fa5a-zA-Z]/.test(s)) return '';
    return s;
  }

  function dedupeKeywords(list) {
    const seen = new Map();
    for (const k of list) {
      const key = k.toLowerCase();
      if (!seen.has(key)) seen.set(key, k);
    }
    return [...seen.values()].slice(0, 300);
  }

  function parseKeepFile(text) {
    const mids = new Set();
    const keywords = [];
    const rows = parseCsv(text);
    if (!rows.length) return { mids, keywords };

    const head = rows[0].map((h) => String(h).trim().toLowerCase());
    const idxMid = head.findIndex((h) => ['mid', 'uid', 'id', '用户id', '用户mid'].includes(h));
    const idxKeep = head.findIndex((h) => ['保留', 'keep', 'whether'].includes(h));

    if (idxMid >= 0) {
      // 表格模式：认「mid」列；有「保留」列就只看该列，否则整份文件视为保留名单
      for (const r of rows.slice(1)) {
        const mid = String(r[idxMid] || '').trim();
        if (!/^\d{3,}$/.test(mid)) continue;
        if (idxKeep >= 0) {
          const v = String(r[idxKeep] || '').trim();
          if (!KEEP_TRUE.has(v) && !KEEP_TRUE.has(v.toLowerCase())) continue;
        }
        mids.add(mid);
      }
      return { mids, keywords };
    }

    // 纯文本模式：数字视为 mid，其余行视为关键词
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      if (s.startsWith('#')) continue;
      const found = s.match(/\d{4,}/g);
      if (found && found.length) found.forEach((m) => mids.add(m));
      else {
        const k = cleanKeyword(s);
        if (k) keywords.push(k);
      }
    }
    return { mids, keywords: dedupeKeywords(keywords) };
  }

  const looksBinary = (bytes) => {
    const n = Math.min(bytes.length, 8192);
    let nul = 0, ctrl = 0;
    for (let i = 0; i < n; i++) {
      const b = bytes[i];
      if (b === 0) nul++;
      else if (b < 9 || (b > 13 && b < 32)) ctrl++;
    }
    return nul > 0 || ctrl / n > 0.02;
  };

  ui.file.addEventListener('change', async () => {
    const f = ui.file.files && ui.file.files[0];
    if (!f) return;
    const resetPicker = () => { try { ui.file.value = ''; } catch (e) { /* ignore */ } };

    try {
      const bytes = new Uint8Array(await f.arrayBuffer());

      // .numbers / .xlsx / .docx 都是 zip，开头是 "PK"
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        setStatus('这个文件是压缩包格式（Numbers / Excel 的表格都这样），读不出里面的内容。\n' +
          '请在 Numbers 里用「文件 → 导出到 → CSV」，再导入那个 .csv。', '#ff8a80');
        resetPicker();
        return;
      }
      if (looksBinary(bytes)) {
        setStatus('这不是文本文件（含二进制内容），已拒绝导入，保留名单没有变化。\n' +
          '请确认导出的是 .csv 或 .txt。', '#ff8a80');
        resetPicker();
        return;
      }

      const text = new TextDecoder('utf-8').decode(bytes);
      if ((text.match(/\uFFFD/g) || []).length > text.length * 0.01) {
        setStatus('文件里有大量乱码，可能不是 UTF-8 文本。\n请用「导出为 CSV」重新导出。', '#ff8a80');
        resetPicker();
        return;
      }

      const { mids, keywords } = parseKeepFile(text);
      if (!mids.size && !keywords.length) {
        setStatus('文件里没读到任何 mid 或关键词。\n如果导入的是 CSV，请确认有 mid 列，且「保留」列填了 1。', '#ffcc80');
        resetPicker();
        return;
      }

      const snap = store.get(KEY.snap, null);
      const known = new Set((snap?.list || []).map((u) => u.mid));
      const matched = [...mids].filter((m) => known.has(m)).length;

      // 覆盖而不是累加：上一次导入的脏数据不会残留
      store.set(KEY.keep, { ts: Date.now(), mids: [...mids], keywords });
      refreshKeepInfo();

      const lines = [`已导入保留名单：${mids.size} 个 mid`];
      if (snap) lines.push(`其中 ${matched} 个在当前关注列表里`);
      if (keywords.length) lines.push(`另有效关键词 ${keywords.length} 个`);
      if (snap && mids.size && matched === 0) lines.push('⚠ 没有一个 mid 对得上，可能导错了文件');
      setStatus(lines.join('\n'), snap && mids.size && matched === 0 ? '#ffcc80' : '#c8e6c9');
      resetPicker();
    } catch (e) {
      setStatus(`导入失败：${e.message}`, '#ff8a80');
      resetPicker();
    }
  });

  ui.keepclear.addEventListener('click', () => {
    store.del(KEY.keep);
    refreshKeepInfo();
    setStatus('保留名单已清空，可以重新导入。');
  });

  function refreshKeepInfo() {
    const keep = store.get(KEY.keep, null);
    const snap = store.get(KEY.snap, null);
    if (!keep || (!keep.mids?.length && !keep.keywords?.length)) {
      ui.keepinfo.textContent = '未导入保留名单';
      return;
    }
    const label = `保留名单：${keep.mids.length} 个 mid` +
      (keep.keywords.length ? ` + ${keep.keywords.length} 个关键词` : '');
    ui.keepinfo.textContent = snap ? `${label}（共 ${snap.total} 个关注）` : label;
  }

  // ======================= 计算待取消名单 =======================
  function buildTargets() {
    const snap = store.get(KEY.snap, null);
    if (!snap || !snap.list?.length) return { error: '还没有盘点数据，请先「盘点关注列表」' };
    const keep = store.get(KEY.keep, { mids: [], keywords: [] }) || { mids: [], keywords: [] };
    const rules = loadRules();

    const keepMids = new Set(keep.mids || []);
    const kws = [
      ...(keep.keywords || []),
      ...(rules.keywords || '').split(/[,，\n]/),
    ].map((s) => String(s).trim().toLowerCase()).filter(Boolean);

    const nowSec = Date.now() / 1000;
    const keepList = [];
    const targets = [];
    const kwHits = new Map();

    for (const u of snap.list) {
      const hay = (u.uname + ' ' + u.sign).toLowerCase();
      let why = '';
      if (keepMids.has(u.mid)) why = '在保留名单';
      else if (rules.protectMutual && u.mutual) why = '互关';
      else if (rules.protectSpecial && u.special) why = '特别关注';
      else if (rules.protectOfficial && u.officialType >= 0) why = '认证账号';
      else if (rules.protectRecentDays > 0 && u.mtime && nowSec - u.mtime < rules.protectRecentDays * 86400) why = `最近${rules.protectRecentDays}天内关注`;
      else if (kws.length) {
        const hit = kws.find((k) => hay.includes(k));
        if (hit) {
          why = '命中保留关键词';
          kwHits.set(hit, (kwHits.get(hit) || 0) + 1);
        }
      }

      if (why) keepList.push({ ...u, why });
      else targets.push(u);
    }

    // 命中率超过 15% 的关键词视为"过宽"，单独提示，避免一个词保护掉半个列表
    const broad = [...kwHits.entries()]
      .filter(([, n]) => n > snap.list.length * 0.15)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    return { targets, keepList, total: snap.list.length, broad, kwCount: kws.length };
  }

  ui.preview.addEventListener('click', () => {
    const r = buildTargets();
    if (r.error) { setStatus(r.error, '#ffcc80'); return; }
    store.set(KEY.targets, { ts: Date.now(), list: r.targets.map((u) => ({ mid: u.mid, uname: u.uname })) });

    const head = r.targets.slice(0, 8).map((u) => '· ' + (u.uname || u.mid)).join('\n');
    const broadText = r.broad.length
      ? '\n⚠ 这些关键词太宽，命中了很多账号：\n' + r.broad.map(([k, n]) => `· ${k}（${n} 个）`).join('\n')
      : '';
    ui.previewinfo.textContent =
      `将取消 ${r.targets.length} 个，保留 ${r.keepList.length} 个（共 ${r.total}）\n` +
      (r.targets.length ? head + (r.targets.length > 8 ? `\n… 等 ${r.targets.length} 个` : '') : '（没有可取消的账号，检查一下保留规则）') +
      (r.kwCount ? `\n生效的关键词：${r.kwCount} 个` : '') +
      broadText;
    setStatus(`名单已生成：取消 ${r.targets.length} / 保留 ${r.keepList.length}`, '#c8e6c9');
    console.table(r.keepList.map((u) => ({ 昵称: u.uname, 原因: u.why })));
  });

  // ======================= 页面点击模式 =======================
  const BTN_SELECTORS = ['.follow-btn__trigger.gray', '.follow-btn__trigger'];

  function getFollowButtons() {
    const seen = new Set();
    const out = [];
    for (const sel of BTN_SELECTORS) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if ((el.textContent || '').includes('已关注')) out.push(el);
      }
      if (out.length) break;
    }
    if (!out.length) {
      // 兜底：找 class 含 follow 且文字恰为「已关注」的可见元素
      for (const el of document.querySelectorAll('[class*="follow"]')) {
        if ((el.textContent || '').trim() === '已关注' && isVisible(el)) out.push(el);
      }
    }
    return out;
  }

  function resolveCard(btn) {
    let node = btn;
    for (let i = 0; i < 10 && node && node !== document.body; i++, node = node.parentElement) {
      const links = [...node.querySelectorAll('a[href]')];
      // 优先用卡片自带的用户链接（带 follow.user_card.click 追踪参数）
      const tracked = links.filter((a) => (a.getAttribute('href') || '').includes('follow.user_card.click'));
      const pool = tracked.length ? tracked : links;
      const mids = pool
        .map((a) => ((a.getAttribute('href') || '').match(/space\.bilibili\.com\/(\d+)/) || [])[1])
        .filter(Boolean);
      const uniq = [...new Set(mids)];
      if (uniq.length === 1) {
        const a = pool.find((x) => (x.getAttribute('href') || '').includes(uniq[0]));
        return { mid: uniq[0], name: (a?.textContent || '').trim() };
      }
      if (uniq.length > 1) return { mid: null, name: '' }; // 层级模糊，放弃以免误点
    }
    return { mid: null, name: '' };
  }

  const hasVerify = () => {
    try { return (document.body.innerText || '').includes(VERIFY_TEXT); }
    catch (e) { return false; }
  };

  const pressEscape = () => {
    for (const type of ['keydown', 'keyup']) {
      document.dispatchEvent(new KeyboardEvent(type, {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true,
      }));
    }
  };

  async function waitCount(before, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      await sleep(120);
      if (hasVerify()) return getFollowButtons().length;
      const n = getFollowButtons().length;
      if (n === before - 1) return n;
    }
    return getFollowButtons().length;
  }

  async function clickUnfollow(btn) {
    pressEscape();
    await sleep(150);
    const before = getFollowButtons().length;
    if (before === 0) return 'empty';

    btn.click();
    let after = await waitCount(before, 2000);
    if (hasVerify()) return 'verify';

    // 偶尔第一次点击只是关掉遗留浮层，确认没变化后补点一次
    if (after !== before - 1 && btn.isConnected && (btn.textContent || '').includes('已关注')) {
      await sleep(260);
      pressEscape();
      await sleep(140);
      if (getFollowButtons().length === before) {
        btn.click();
        after = await waitCount(before, 2000);
      }
    }
    if (hasVerify()) return 'verify';
    return after === before - 1 ? 'ok' : 'fail';
  }

  const fetchLiveTotal = async () => {
    try {
      const data = await fetchPage(1, 1);
      return Number(data.total) || 0;
    } catch (e) {
      return null;
    }
  };

  function gotoPage(p) {
    const url = new URL(location.href);
    url.searchParams.set('page', String(p));
    if (url.href === location.href) {
      location.reload();       // 同址刷新：直接 reload，避免依赖“赋相同 URL 也刷新”的行为
    } else {
      location.href = url.href;
    }
  }

  async function waitPageReady(timeout) {
    const end = Date.now() + (timeout || 30000);
    while (Date.now() < end) {
      if (hasVerify()) return 'verify';
      if (getFollowButtons().length > 0) return 'ready';
      const t = await fetchLiveTotal();
      if (t === 0) return 'complete';
      await sleep(500);
    }
    return 'timeout';
  }

  async function pauseForVerify() {
    setStatus('B站要求手机号验证，请在页面上手动完成。\n验证窗口消失后会自动继续。', '#ffcc80');
    while (loadRun().running && hasVerify()) await sleep(1500);
    if (loadRun().running) {
      setStatus('验证已解除，继续…', '#c8e6c9');
      await sleep(1200);
    }
  }

  // ======================= 接口模式 =======================
  async function runByApi() {
    const st = loadRun();
    const targets = store.get(KEY.targets, { list: [] });
    const list = targets.list || [];
    const csrf = getCookie('bili_jct');
    if (!csrf) { stopRun('没找到 bili_jct，请刷新页面确认已登录'); return; }
    const rules = loadRules();

    let fails = 0;
    for (const u of list) {
      const cur = loadRun();
      if (!cur.running) return;
      if (cur.done.includes(u.mid)) continue;
      if (cur.success - cur.runStart >= rules.maxPerRun) { stopRun(`达到单次上限 ${rules.maxPerRun} 个，已停止`); return; }

      const body = new URLSearchParams({ fid: u.mid, act: '2', re_src: '11', csrf });
      let json = null;
      try {
        const res = await fetch('https://api.bilibili.com/x/relation/modify', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        json = await res.json();
      } catch (e) {
        json = { code: -1, message: e.message };
      }

      if (json && json.code === 0) {
        fails = 0;
        const next = saveRun({ success: cur.success + 1, done: [...cur.done, u.mid] });
        setStatus(`接口模式：已取消 ${next.success - next.runStart}/${rules.maxPerRun}\n最近：${u.uname}`, '#c8e6c9');
      } else if (json && (json.code === -352 || json.code === -412)) {
        stopRun(`触发风控（${json.code}），已停止。\n过几小时再点「开始」，会从断点继续。`);
        return;
      } else if (json && (json.code === -101 || json.code === -111)) {
        stopRun('登录状态或 CSRF 失效，请刷新页面重新登录');
        return;
      } else {
        fails++;
        saveRun({ failed: [...cur.failed, u.mid] });
        if (fails >= 3) { stopRun(`连续失败 ${fails} 次（${json?.code} ${json?.message || ''}），已停止`); return; }
      }

      const n = loadRun().success;
      await sleep(rand(API_DELAY));
      if (n % API_BATCH === 0) await sleep(rand([8000, 15000]));
    }
    stopRun('名单执行完毕');
  }

  // ======================= 页面点击模式主循环 =======================
  async function runByDom() {
    let st = loadRun();
    const targets = store.get(KEY.targets, { list: [] });
    const targetMids = new Set((targets.list || []).map((u) => u.mid));
    if (!targetMids.size) { stopRun('待取消名单为空，请先点「预览」'); return; }
    const rules = loadRules();

    // 同步当前 URL 的页码
    const urlPage = Number(new URL(location.href).searchParams.get('page') || 1) || 1;
    st = saveRun({ page: urlPage });

    const ready = await waitPageReady(30000);
    if (ready === 'verify') { await pauseForVerify(); if (loadRun().running) runByDom(); return; }
    if (ready === 'complete') { finish('关注数已为 0'); return; }
    if (ready !== 'ready') { stopRun('没有等到关注列表加载。请刷新页面后重试。'); return; }

    // 翻页有效性检查：若新一页的首个账号与上一页相同，说明 ?page= 没生效，停止而不是空转
    const firstBtn0 = getFollowButtons()[0];
    const firstMid = firstBtn0 ? resolveCard(firstBtn0).mid : null;
    if (firstMid && st.page > 1 && Number(st.lastPage) === st.page - 1 &&
        st.lastFirstMid && firstMid === st.lastFirstMid) {
      stopRun(`翻页似乎没有生效（第 ${st.page} 页与第 ${st.page - 1} 页内容相同），已停止以免空转。\n可手动翻页后点「开始」继续。`);
      return;
    }

    let clicked = 0;
    let blocked = 0;
    let resolved = 0;

    while (loadRun().running && clicked < PAGE_SIZE) {
      if (hasVerify()) { await pauseForVerify(); continue; }

      const cur = loadRun();
      if (cur.success - cur.runStart >= rules.maxPerRun) {
        stopRun(`达到单次上限 ${rules.maxPerRun} 个，已停止。\n再点「开始」可继续。`);
        return;
      }

      const btns = getFollowButtons();
      if (!btns.length) break;

      let picked = null, meta = null;
      for (const b of btns) {
        const info = resolveCard(b);
        if (!info.mid) { blocked++; continue; }
        resolved++;
        if (!targetMids.has(info.mid)) continue; // 不在待取消名单里 -> 保留
        picked = b; meta = info;
        break;
      }
      if (!picked) break; // 本页没有待取消账号

      const result = await clickUnfollow(picked);
      if (result === 'verify') { await pauseForVerify(); continue; }
      if (result === 'empty') break;
      if (result !== 'ok') {
        stopRun(`账号「${meta.name || meta.mid}」取关后按钮数没有变化，已停止以免误操作。`);
        return;
      }

      clicked++;
      st = saveRun({ success: cur.success + 1, passClicks: cur.passClicks + 1 });
      setStatus(
        `页面模式：本页 ${clicked}/${PAGE_SIZE}，累计 ${st.success}\n第 ${st.pass} 轮 · 第 ${st.page} 页\n刚取消：${meta.name}`,
        '#c8e6c9'
      );
      await sleep(rand(CLICK_DELAY));
    }

    if (!loadRun().running) { setStatus(`已停止。累计取消 ${loadRun().success} 个`); return; }

    const total = await fetchLiveTotal();
    if (total === 0) { finish('关注数已为 0'); return; }
    if (total == null) { stopRun('读取「关注总数」失败，已停止以免空转。\n请刷新页面后点「开始」继续。'); return; }

    if (clicked === 0 && blocked > 0 && resolved === 0) {
      stopRun(`本页 ${blocked} 个卡片都识别不出 mid（页面结构可能变了），已停止。`);
      return;
    }

    const maxPage = Math.max(1, Math.ceil((total || 0) / PAGE_SIZE));
    let nextPage = st.page;
    if (clicked > 0) {
      nextPage = st.page;              // 同页刷新，列表会补位
    } else {
      if (st.page < maxPage) {
        nextPage = st.page + 1;        // 本页全是保留账号，翻下一页
      } else if (st.passClicks > 0) {
        nextPage = 1;                  // 到底了但还有进展，从第一页再来一轮（补漏）
        st = saveRun({ pass: st.pass + 1, passClicks: 0 });
      } else {
        finish(`没有可取消的账号了（剩余 ${total} 个都不在清理范围内）`);
        return;
      }
    }

    st = saveRun({ page: nextPage, lastPage: st.page, lastFirstMid: firstMid });
    setStatus(
      `当前剩余 ${total} 个，第 ${st.pass} 轮 · 第 ${st.page} 页\n2 秒后刷新继续…`,
      '#9aa0a6'
    );
    await sleep(2000);
    if (loadRun().running) gotoPage(st.page);
  }

  // ======================= 运行控制 =======================
  function stopRun(msg) {
    saveRun({ running: false });
    if (msg) setStatus(msg, '#ffcc80');
    refreshPanelState();
  }

  function finish(msg) {
    const st = loadRun();
    saveRun({ running: false });
    setStatus(`完成：${msg}\n本次共取消 ${st.success} 个`, '#c8e6c9');
    refreshPanelState();
  }

  function runEngine() {
    const st = loadRun();
    if (!st.running) return;
    if (st.engine === 'api') runByApi();
    else runByDom();
  }

  function refreshPanelState() {
    const st = loadRun();
    ui.start.textContent = st.running ? '运行中…' : '开始';
    ui.start.disabled = st.running;
    ui.stop.disabled = !st.running;
    const t = store.get(KEY.targets, null);
    if (st.success) {
      const remain = t?.list ? t.list.length - st.done.length : null;
      ui.previewinfo.textContent = `已取消累计 ${st.success} 个` + (remain != null && remain > 0 ? `，名单剩余 ${remain} 个` : '');
    }
  }

  ui.start.addEventListener('click', () => {
    const rules = syncRulesFromForm();
    const targets = store.get(KEY.targets, { list: [] });
    if (!targets.list?.length) {
      setStatus('还没有待取消名单，请先点「③ 计算将取消的名单」', '#ffcc80');
      return;
    }
    const snap = store.get(KEY.snap, null);
    if (snap && snap.mid && currentMid() && snap.mid !== currentMid()) {
      setStatus('当前页面的账号和盘点时不一致，已拒绝执行。\n请刷新页面后重新盘点。', '#ff8a80');
      return;
    }
    const st = loadRun();
    if (st.running) return;

    const done = new Set(st.done);
    const remain = targets.list.filter((u) => !done.has(u.mid)).length;
    if (!remain) { setStatus('名单里的账号已经全部处理完了。\n如果还有想清理的，重新点「预览」。', '#c8e6c9'); return; }

    const n = Math.min(remain, rules.maxPerRun);
    const mode = rules.engine === 'api' ? '接口直调' : '页面点击';
    const keepCfg = store.get(KEY.keep, { mids: [], keywords: [] }) || { mids: [], keywords: [] };
    const keepEmpty = !(keepCfg.mids || []).length &&
      !(keepCfg.keywords || []).length &&
      !String(rules.keywords || '').trim();
    const ok = confirm(
      (keepEmpty ? '⚠ 保留名单是空的，这份名单会取消「全部」关注。\n\n' : '') +
      `即将取消关注 ${n} 个账号（名单共 ${targets.list.length}，已处理 ${st.done.length}）。\n\n` +
      `模式：${mode}\n` +
      (rules.engine === 'dom' ? '页面会自己刷新并继续，作业期间别关这个标签页。\n' : '') +
      '\n取消后，关注时间 / 分组 / 特别关注状态无法恢复。确定开始？'
    );
    if (!ok) return;

    saveRun({
      running: true,
      engine: rules.engine,
      runStart: st.success,
      startedAt: st.startedAt || Date.now(),
    });
    refreshPanelState();
    runEngine();
  });

  ui.stop.addEventListener('click', () => stopRun(`已手动停止。累计取消 ${loadRun().success} 个`));

  ui.reset.addEventListener('click', () => {
    if (!confirm('清空盘点数据、保留名单、待取消名单和进度？\n（已取消的关注不会恢复）')) return;
    Object.values(KEY).forEach((k) => store.del(k));
    ui.previewinfo.textContent = '';
    setStatus('已清空，可重新开始。');
    refreshPanelState();
    refreshKeepInfo();
  });

  // ======================= 启动 =======================
  syncFormFromRules();
  refreshKeepInfo();
  refreshPanelState();

  const boot = loadRun();
  if (boot.running) {
    setStatus(`检测到未完成任务，自动继续…\n累计已取消 ${boot.success} 个`, '#c8e6c9');
    setTimeout(runEngine, 1500);
  } else {
    setStatus('待命。先点「盘点关注列表」。');
  }
})();
