const fs = require('fs');

// ---- 极简 DOM 垫片 ----
class El {
  constructor(tag='div'){ this.tagName=tag; this.style={}; this.children=[]; this._text=''; this.value=''; this.checked=false; this.disabled=false; this.files=null; this.isConnected=true; this.offsetWidth=1; }
  set cssText(v){ this.style.cssText=v; }
  set innerHTML(v){ this._html=v; }
  get innerHTML(){ return this._html||''; }
  set textContent(v){ this._text=v; }
  get textContent(){ return this._text; }
  querySelector(){ return makeEl(); }
  querySelectorAll(){ return []; }
  addEventListener(){}
  appendChild(c){ this.children.push(c); return c; }
  remove(){}
  click(){}
  getAttribute(){ return null; }
}

const elCache = new Map();
function makeEl(){ return new El(); }
function keyed(sel){
  if(!elCache.has(sel)) elCache.set(sel, makeEl());
  return elCache.get(sel);
}

const documentStub = {
  createElement: (t)=>makeEl(),
  body: Object.assign(makeEl('body'), { innerText:'', appendChild(c){ this.children.push(c); return c; } }),
  querySelectorAll: ()=>[],
  querySelector: ()=>makeEl(),
  get cookie(){ return 'bili_jct=deadbeef; SESSDATA=abc; DedeUserID=12345678'; },
  dispatchEvent(){},
  title:'',
  addEventListener(){},
};

const storeMap = new Map();
globalThis.localStorage = {
  getItem:(k)=> storeMap.has(k)? storeMap.get(k): null,
  setItem:(k,v)=>{ storeMap.set(k, String(v)); },
  removeItem:(k)=> storeMap.delete(k),
};
globalThis.document = documentStub;
globalThis.window = globalThis;
globalThis.location = { pathname:'/12345678/relation/follow', search:'', href:'https://space.bilibili.com/12345678/relation/follow' };
globalThis.confirm = ()=>true;
globalThis.alert = ()=>{};
globalThis.KeyboardEvent = class { constructor(){} };
globalThis.Blob = class {};

const path = require('path');
let src = fs.readFileSync(path.join(__dirname, '..', 'bili-tidy.user.js'), 'utf8');

// 注入测试导出
const marker = '})();';
const idx = src.lastIndexOf(marker);
const inject = `
  globalThis.__TEST__ = { parseCsv, parseKeepFile, buildTargets, csvCell, normalize, countOf, fmtTime, resolveCard, saveTextFile, cleanKeyword };
`;
src = src.slice(0, idx) + inject + src.slice(idx);

try {
  (0, eval)(src);
  console.log('BOOT: OK');
} catch (e) {
  console.log('BOOT FAILED:', e.message);
  console.log(e.stack.split('\n').slice(0,3).join('\n'));
  process.exit(1);
}

const T = globalThis.__TEST__;
const assert = require('assert');

// 1. CSV 解析（含逗号、引号、换行）
{
  const rows = T.parseCsv('a,b,c\n"x,1","he said ""hi""",\n');
  assert.deepStrictEqual(rows[0], ['a','b','c']);
  assert.deepStrictEqual(rows[1], ['x,1','he said "hi"','']);
  console.log('CSV parse: OK');
}

// 2. 导出格式后再导入：只有「保留=1」的行被保留
{
  const csv = [
    'mid,昵称,签名,关注时间,互关,特别关注,认证,分组,保留',
    '1001,张三,签名A,2020-01-01,0,0,0,,1',
    '1002,李四,签名B,2021-01-01,1,0,0,,',
    '1003,"王,五",签名C,2022-01-01,0,1,0,,0',
  ].join('\r\n');
  const r = T.parseKeepFile(csv);
  assert.deepStrictEqual([...r.mids], ['1001']);
  console.log('Keep CSV import: OK');
}

// 3. 纯文本名单
{
  const r = T.parseKeepFile('123456\nhttps://space.bilibili.com/654321\n# 注释\n某UP主\n');
  assert.deepStrictEqual([...r.mids].sort(), ['123456','654321']);
  assert.deepStrictEqual(r.keywords, ['某UP主']);
  console.log('Keep text import: OK');
}

// 4. 筛选规则
{
  const snap = { mid:'12345678', total:6, list:[
    { mid:'1', uname:'互关老友', sign:'', mtime:100, mutual:true,  special:false, officialType:-1, officialDesc:'', tag:'' },
    { mid:'2', uname:'特别关心', sign:'', mtime:100, mutual:false, special:true,  officialType:-1, officialDesc:'', tag:'' },
    { mid:'3', uname:'官方认证', sign:'', mtime:100, mutual:false, special:false, officialType:1,  officialDesc:'某某机构', tag:'' },
    { mid:'4', uname:'保留词UP', sign:'摄影', mtime:100, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' },
    { mid:'5', uname:'垃圾号A', sign:'关注领取福利', mtime:100, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' },
    { mid:'6', uname:'垃圾号B', sign:'', mtime:100, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' },
  ]};
  localStorage.setItem('bili:tidy:v1:snapshot', JSON.stringify(snap));
  localStorage.setItem('bili:tidy:v1:keep', JSON.stringify({ mids:['4'], keywords:[] }));
  localStorage.setItem('bili:tidy:v1:rules', JSON.stringify({
    protectMutual:true, protectSpecial:true, protectOfficial:true, protectRecentDays:0, keywords:'摄影', maxPerRun:100, engine:'dom',
  }));
  const r = T.buildTargets();
  const got = r.targets.map(u=>u.mid).sort();
  assert.deepStrictEqual(got, ['5','6']);
  assert.strictEqual(r.keepList.length, 4);
  console.log('Targets filter: OK -> 取消', got, '保留', r.keepList.map(u=>u.uname));
}

// 5. 保留最近 N 天
{
  const nowSec = Math.floor(Date.now()/1000);
  const snap = { mid:'x', total:2, list:[
    { mid:'10', uname:'刚关注的', sign:'', mtime: nowSec-3600, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' },
    { mid:'11', uname:'很久以前', sign:'', mtime: nowSec-400*86400, mutual:false, special:false, officialType:-1, officialDesc:'', tag:'' },
  ]};
  localStorage.setItem('bili:tidy:v1:snapshot', JSON.stringify(snap));
  localStorage.setItem('bili:tidy:v1:keep', JSON.stringify({ mids:[], keywords:[] }));
  localStorage.setItem('bili:tidy:v1:rules', JSON.stringify({ protectMutual:false, protectSpecial:false, protectOfficial:false, protectRecentDays:30, keywords:'', maxPerRun:100, engine:'dom' }));
  const r = T.buildTargets();
  assert.deepStrictEqual(r.targets.map(u=>u.mid), ['11']);
  console.log('Recent-days protect: OK');
}


// 6. 卡片 mid 解析：优先带追踪参数的用户链接，歧义时放弃
{
  const mk = (href, text) => ({ getAttribute: () => href, textContent: text });
  const mkNode = (links, parent=null) => ({ parentElement: parent, querySelectorAll: () => links });
  const body = mkNode([], null);

  // 情形A：卡片里有 1 个用户链接(带追踪) + 1 个视频链接
  const cardA = mkNode([
    mk('//space.bilibili.com/123?spm_id_from=333.999.follow.user_card.click', '张三'),
    mk('//www.bilibili.com/video/BV1xx', '某个视频'),
  ], body);
  const btnA = mkNode([], cardA);
  const rA = T.resolveCard(btnA);
  assert.strictEqual(rA.mid, '123');
  assert.strictEqual(rA.name, '张三');

  // 情形B：同一层出现两个不同 mid -> 判为歧义，返回 null（宁可跳过也不误点）
  const cardB = mkNode([
    mk('//space.bilibili.com/123', '张三'),
    mk('//space.bilibili.com/456', '李四'),
  ], body);
  const rB = T.resolveCard(mkNode([], cardB));
  assert.strictEqual(rB.mid, null);

  // 情形C：协议相对链接、无追踪参数
  const cardC = mkNode([mk('//space.bilibili.com/456', '李四')], body);
  assert.strictEqual(T.resolveCard(mkNode([], cardC)).mid, '456');

  console.log('Card mid resolve: OK');
}


// 7. 导出：优先另存为对话框；不可用时退化为剪贴板
(async () => {
  {
    let written = null;
    globalThis.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async (b) => { written = b; },
        close: async () => {},
      }),
    });
    const r = await T.saveTextFile('a.csv', 'mid,名字\n1,张三');
    assert.strictEqual(r, 'saved');
    assert.ok(written instanceof Blob, '应写入 Blob');
    console.log('saveTextFile(picker): OK');
  }

  {
    delete globalThis.showSaveFilePicker;
    let clip = null;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async (t) => { clip = t; } } },
    });
    const r = await T.saveTextFile('b.csv', 'mid,名字\n1,李四');
    assert.strictEqual(r, 'clipboard');
    assert.strictEqual(clip, 'mid,名字\n1,李四');
    console.log('saveTextFile(clipboard fallback): OK');
  }

  {
    // 用户点了取消
    globalThis.showSaveFilePicker = async () => { const e = new Error('cancel'); e.name = 'AbortError'; throw e; };
    const r = await T.saveTextFile('c.csv', 'x');
    assert.strictEqual(r, 'abort');
    console.log('saveTextFile(cancel): OK');
  }

  
// 8. 关键词清洗：垃圾词必须清掉，正常词保留
{
  const cases = [
    ['a', ''], ['.', ''], ['/', ''], ['\u0000\u0005', ''], ['\uFFFD', ''],
    ['ab', 'ab'], ['摄影', '摄影'], ['photo', 'photo'], ['Chris老师', 'Chris老师'],
    ['x'.repeat(31), ''],
  ];
  for (const [input, expect] of cases) {
    assert.strictEqual(T.cleanKeyword(input), expect, `cleanKeyword(${JSON.stringify(input)})`);
  }
  console.log('cleanKeyword: OK');
}

// 9. 二进制内容即使漏过入口检查，也不能产生"危险关键词"
{
  // 自造一段"像 zip 一样"的二进制：PK 头 + 含 NUL/控制字符的字节流
  const bin = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 73 + 11) % 256)),
  ]).toString('utf8');
  const r = T.parseKeepFile(bin);
  // 每个关键词都必须能通过清洗（无控制字符、长度合法）
  for (const k of r.keywords) {
    assert.strictEqual(T.cleanKeyword(k), k, `关键词未清洗干净: ${JSON.stringify(k)}`);
    assert.ok(k.length >= 2 && k.length <= 30, `关键词长度异常: ${JSON.stringify(k)}`);
  }
  assert.ok(r.keywords.length <= 300, '关键词应被上限截断');
  console.log(`Binary garbage: 关键词 ${r.keywords.length} 个（均通过清洗、已被上限截断）`);
}

  console.log('\nALL TESTS PASSED');
})();

