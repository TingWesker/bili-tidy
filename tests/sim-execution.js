const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'bili-tidy.user.js'), 'utf8');
const assert = require('assert');
const realSetTimeout = setTimeout;
const sleepReal = (ms)=>new Promise(r=>realSetTimeout(r,ms));

const PAGE = 24;

function makeRun(dataset, {keep = new Set(), pageSize = 60, fetchImpl = null} = {}) {
  let reloads = 0;
  let href = 'https://space.bilibili.com/12345678/relation/follow';
  let version = 0;
  const storeMap = new Map();

  globalThis.localStorage = {
    getItem:(k)=> storeMap.has(k)? storeMap.get(k): null,
    setItem:(k,v)=>{ storeMap.set(k, String(v)); },
    removeItem:(k)=> storeMap.delete(k),
  };

  const pageOf = (p) => dataset.slice((p-1)*PAGE, p*PAGE);

  function buildCards() {
    const p = Number(new URL(href).searchParams.get('page') || 1) || 1;
    return pageOf(p).map(u => {
      const link = {
        getAttribute: (a) => a === 'href' ? `//space.bilibili.com/${u.mid}?spm_id_from=333.999.follow.user_card.click` : null,
        textContent: u.name,
      };
      const card = { parentElement: documentStub.body, querySelectorAll: () => [link] };
      const btn = {
        textContent: '已关注', isConnected: true, offsetWidth: 1,
        parentElement: card,
        querySelectorAll: () => [],
        click() {
          const i = dataset.findIndex(x => x.mid === u.mid);
          if (i >= 0) dataset.splice(i, 1);   // 取关后从关注列表消失
          btn.textContent = '关注';
        },
      };
      return btn;
    });
  }

  class El {
    constructor(t='div'){ this.tagName=t; this.style={}; this._text=''; this.value=''; this.checked=false; this.disabled=false; this.files=null; this.offsetWidth=1; this.isConnected=true; }
    set cssText(v){ this.style.cssText=v; }
    set innerHTML(v){ this._html=v; }
    get innerHTML(){ return this._html||''; }
    set textContent(v){ this._text=v; }
    get textContent(){ return this._text; }
    querySelector(){ return new El(); }
    querySelectorAll(){ return []; }
    addEventListener(){}
    appendChild(c){ return c; }
    remove(){}
    click(){}
    getAttribute(){ return null; }
  }

  let cards = [];
  const documentStub = {
    createElement: () => new El(),
    querySelectorAll: (sel) => {
      if (sel === '.follow-btn__trigger.gray' || sel === '.follow-btn__trigger') return cards;
      return [];
    },
    get cookie(){ return 'bili_jct=x'; },
    dispatchEvent(){},
    addEventListener(){},
    title:'',
  };
  documentStub.body = Object.assign(new El('body'), { innerText: '' });

  globalThis.document = documentStub;
  globalThis.window = globalThis;
  globalThis.location = {
    pathname: '/12345678/relation/follow',
    get href(){ return href; },
    set href(v){ href = v; version++; },
    reload(){ version++; },
    get search(){ return new URL(href).search; },
  };
  globalThis.confirm = () => true;
  globalThis.KeyboardEvent = class {};
  globalThis.setTimeout = (fn, ms) => realSetTimeout(fn, Math.min(ms||0, 2));
  globalThis.fetch = async (url) => {
    if (fetchImpl) return fetchImpl(url);
    if (String(url).includes('relation/followings')) {
      return { json: async () => ({ code: 0, data: { total: dataset.length, list: [] } }) };
    }
    return { json: async () => ({ code: 0 }) };
  };

  return {
    boot() {
      delete globalThis.window.__BILI_TIDY__;
      cards = buildCards();
      (0, eval)(SRC);
    },
    async settle(ms=40){ await sleepReal(ms); },
    get reloads(){ return reloads; },
    version: () => version,
    url: () => href,
    seed(obj) { for (const [k,v] of Object.entries(obj)) storeMap.set('bili:tidy:v1:'+k, JSON.stringify(v)); },
    read(key){ const v = storeMap.get('bili:tidy:v1:'+key); return v? JSON.parse(v): null; },
    dataset,
  };
}

function mkData(n){
  return Array.from({length:n}, (_,i)=>({ mid: String(10000+i), name: 'UP' + i }));
}

async function scenario(name, data, keepMids, opts){
  const env = makeRun(data, opts || {});
  const keep = new Set(keepMids || []);
  env.seed({
    snapshot: { mid:'12345678', ts: Date.now(), total: data.length, list: data.map(u=>({ mid:u.mid, uname:u.name, sign:'', mtime:0, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' })) },
    keep: { mids: [...keep], keywords: [] },
    rules: { protectMutual:false, protectSpecial:false, protectOfficial:false, protectRecentDays:0, keywords:'', maxPerRun:2000, engine:'dom' },
    targets: { ts: Date.now(), list: data.filter(u=>!keep.has(u.mid)).map(u=>({ mid:u.mid, uname:u.name })) },
    run: { running:true, engine:'dom', page:1, pass:1, success:0, passClicks:0, runStart:0, startedAt:Date.now(), done:[], failed:[] },
  });

  env.boot();

  let guard = 0;
  while (guard++ < 60) {
    const v0 = env.version();
    const t0 = Date.now();
    let advanced = false;
    while (Date.now() - t0 < 15000) {
      await env.settle(30);
      const st = env.read('run') || {};
      if (!st.running) { advanced = true; break; }
      if (env.version() !== v0) { advanced = true; break; }
    }
    const st = env.read('run') || {};
    if (!st.running) break;
    if (!advanced) throw new Error('卡住：15 秒内既没有刷新也没有结束（running 仍为 true）');
    env.boot();
  }

  const st = env.read('run') || {};
  console.log(`\n[${name}] 剩余=${env.dataset.length} 取消=${st.success} 轮次=${st.pass} 页面切换=${guard} 收敛=${!st.running}`);
  return { env, st };
}

(async () => {
  // 场景1：全部取关
  {
    const data = mkData(60);
    const { env, st } = await scenario('全部取关', data, []);
    assert.strictEqual(env.dataset.length, 0, '应全部取消');
    assert.strictEqual(st.success, 60, '计数应为60');
    assert.ok(!st.running, '应已结束');
  }

  // 场景2：保留前10个
  {
    const data = mkData(60);
    const keep = data.slice(0,10).map(u=>u.mid);
    const { env, st } = await scenario('保留前10', data, keep);
    assert.strictEqual(env.dataset.length, 10, '应剩10个');
    assert.deepStrictEqual(env.dataset.map(u=>u.mid), keep, '剩下的应正好是保留名单');
  }

  // 场景3：保留分散在中间的10个
  {
    const data = mkData(60);
    const keep = [3,9,14,22,27,33,41,48,52,58].map(i=>data[i].mid);
    const { env } = await scenario('保留分散10个', data, keep);
    assert.strictEqual(env.dataset.length, 10, '应剩10个');
    assert.deepStrictEqual(env.dataset.map(u=>u.mid).sort(), [...keep].sort(), '剩下应正好是保留名单');
  }


  // 场景4：接口模式遇 -352 立即熔断
  {
    const data = mkData(6);
    let n = 0;
    const env = makeRun(data, { fetchImpl: async (url) => {
      if (String(url).includes('relation/modify')) {
        n++;
        if (n <= 3) return { json: async () => ({ code: 0 }) };
        return { json: async () => ({ code: -352, message: '风控' }) };
      }
      return { json: async () => ({ code: 0, data: { total: data.length, list: [] } }) };
    }});
    env.seed({
      snapshot: { mid:'12345678', ts: Date.now(), total: data.length, list: data.map(u=>({ mid:u.mid, uname:u.name, sign:'', mtime:0, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' })) },
      keep: { mids: [], keywords: [] },
      rules: { protectMutual:false, protectSpecial:false, protectOfficial:false, protectRecentDays:0, keywords:'', maxPerRun:100, engine:'api' },
      targets: { ts: Date.now(), list: data.map(u=>({ mid:u.mid, uname:u.name })) },
      run: { running:true, engine:'api', page:1, pass:1, success:0, passClicks:0, runStart:0, startedAt:Date.now(), done:[], failed:[] },
    });
    env.boot();
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      await env.settle(50);
      if (!(env.read('run')||{}).running) break;
    }
    const st = env.read('run') || {};
    console.log(`\n[接口-352熔断] 取消=${st.success} 请求=${n} running=${st.running}`);
    assert.strictEqual(st.success, 3, '风控前应成功 3 个');
    assert.strictEqual(st.running, false, '遇 -352 必须停止');
    assert.strictEqual(n, 4, '熔断后不应继续请求');
  }

  console.log('\nSIMULATION PASSED');
  process.exit(0);
})().catch(e => { console.error('SIM FAILED:', e.message); process.exit(1); });
