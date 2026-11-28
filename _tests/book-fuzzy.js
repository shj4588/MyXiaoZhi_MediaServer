'use strict';
/**
 * v1.7.59 续播兜底：书名识别错了 → 用相似度把记录找回来。
 *
 *   node _tests/book-fuzzy.js
 *
 * 现场（14 的 /v1/resume 日志实锤）：
 *   `dev=C46E7B64C586 q=遮田`（用户说的是「遮天」）、`q=凡人修仙转`（「凡人修仙传」）。
 *   设备拿 ASR 认错的名字来查，原来的匹配只有「双向包含」⇒ 一条记录都命不中 ⇒
 *   设备当「这本书没听过」⇒ 从第 1 集开始播。记录没坏，是**找记录用的名字**错了。
 *
 * 覆盖：
 *   ① bookSim 打分：同音错字（遮田/遮天、凡人修仙转/传）≥ 阈值
 *   ② bookSim 不误伤：真不同的书（遮地/遮天、星辰变/星辰诀）< 阈值
 *   ③ histResumeShared：精确层落空才跑相似层，命中带 fuzzy/score/from，book 用记录真名
 *   ④ 组隔离仍然生效（别的组的记录不许被相似层捞出来）
 *   ⑤ allowFuzzy=false（?fuzzy=0）彻底关掉这层
 *   ⑥ 完全不像的书名 ⇒ 找不到（宁可从头播，也不能续到别的书上）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'bookfuzzy-hist-' + process.pid + '.json');
const DGT = path.join(os.tmpdir(), 'bookfuzzy-dg-' + process.pid + '.json');
process.env.HIST_FILE = TMP;
process.env.DG_FILE = DGT;
try { fs.unlinkSync(TMP); } catch { /* 本来就没有 */ }
try { fs.unlinkSync(DGT); } catch { /* 本来就没有 */ }

const S = require('../server.js');

let pass = 0, fail = 0;
const eq = (a, b, m) => {
  if (JSON.stringify(a) === JSON.stringify(b)) { pass++; return; }
  fail++; console.log('  ✗ ' + m + '  期望 ' + JSON.stringify(b) + '  实得 ' + JSON.stringify(a));
};
const ok = (v, m) => { if (v) { pass++; return; } fail++; console.log('  ✗ ' + m); };
const ge = (v, n, m) => ok(v >= n, m + '（实得 ' + v + '，要求 ≥ ' + n + '）');
const lt = (v, n, m) => ok(v < n, m + '（实得 ' + v + '，要求 < ' + n + '）');

const NOW = Date.now();

function seed() {
  const h = S.histLoad();
  h.books = {};
  const put = (book, q, grp, ep, pos, at) => {
    h.books['g:' + grp + '|' + book] = {
      kind: 'book', book, q, grp, ep, pos, dur: 0, at,
      dev: 'AAAA11112222', fin: false,
    };
  };
  put('遮天', '遮天', 'default', 705, 227, NOW - 60e3);
  put('凡人修仙传', '凡人修仙传', 'default', 14, 241, NOW - 120e3);
  put('星辰变', '星辰变', 'default', 3, 10, NOW - 180e3);
  put('三体', '三体', 'default', 4, 295, NOW - 240e3);
  put('死神永生Ⅲ', '死神永生Ⅲ', 'default', 2, 37, NOW - 300e3);
  put('遮天', '遮天', 'solo:BBBB33334444', 99, 5, NOW - 3e3);   // 别的组，不该被 default 读到
  h.books['g:default|song|晴天'] = {
    kind: 'song', book: '晴天', q: '晴天', grp: 'default',
    ep: 1, pos: 0, at: NOW - 30e3, dev: 'AAAA11112222',
    tracks: [{ name: '晴天', rid: '1' }],
  };
  S.histFlush();
}

seed();

console.log('① 同音/形近打分');
eq(S.bookSim('遮天', '遮天'), 1, '同名 = 1');
ge(S.bookSim('遮田', '遮天'), 0.9, '遮田 vs 遮天（同音）');
ge(S.bookSim('凡人修仙转', '凡人修仙传'), 0.68, '凡人修仙转 vs 凡人修仙传');
ge(S.bookSim('遮天', '遮天 全集'), 0.9, '遮天 vs 遮天 全集（包含）');
ge(S.bookSim('遮天（多人剧）', '遮天'), 0.9, '带后缀版本号');

console.log('② 不误伤真正的另一本书');
lt(S.bookSim('遮地', '遮天'), 0.68, '遮地 vs 遮天（不同音不同字）');
lt(S.bookSim('星辰变', '星辰诀'), 0.68, '星辰变 vs 星辰诀');
ge(S.bookSim('写你', '仙逆'), 0.68, '写你 vs 仙逆（同音近读，pinyin 纠偏那套本来就认）');

console.log('③ 精确层落空 → 相似层找回，book 用记录真名');
const r1 = S.histResumeShared('遮田', 'book', 'default');
ok(!!r1, '遮田 能找回一条记录');
eq(r1 && r1.book, '遮天', 'book 回记录里的真名（不是用户说的错名）');
eq(r1 && r1.ep, 705, '集号跟着记录走');
eq(r1 && r1.fuzzy, true, '带 fuzzy 标记');
eq(r1 && r1.from, '遮田', 'from 记下用户原话（排查用）');
ge(r1 && r1.score, 0.9, 'score 回填');

const r2 = S.histResumeShared('凡人修仙转', 'book', 'default');
eq(r2 && r2.book, '凡人修仙传', '凡人修仙转 → 凡人修仙传');
eq(r2 && r2.ep, 14, '集号 14');
eq(r2 && r2.fuzzy, true, 'fuzzy 标记');

const r3 = S.histResumeShared('遮天', 'book', 'default');
eq(r3 && r3.fuzzy, undefined, '精确命中不带 fuzzy（老路径行为不变）');
eq(r3 && r3.ep, 705, '精确命中集号');

console.log('④ 组隔离');
const r4 = S.histResumeShared('遮天', 'book', 'default');
eq(r4 && r4.ep, 705, 'default 组读自己的记录');
const r5 = S.histResumeShared('遮田', 'book', 'solo:BBBB33334444');
eq(r5 && r5.ep, 99, '独立组只认自己的记录');
const r6 = S.histResumeShared('遮田', 'book', 'g_nope');
eq(r6, null, '不存在的组查不到（相似层也守组边界）');

console.log('⑤ ?fuzzy=0 关掉这层');
eq(S.histResumeShared('遮田', 'book', 'default', false), null, 'fuzzy=0 ⇒ 认错的名字查不到');
ok(!!S.histResumeShared('遮天', 'book', 'default', false), 'fuzzy=0 不影响精确命中');

console.log('⑥ 完全不像 ⇒ 不猜');
eq(S.histResumeShared('红楼梦', 'book', 'default'), null, '红楼梦 不在记录里 ⇒ null');
eq(S.histResumeShared('三体死神永生', 'book', 'default') && S.histResumeShared('三体死神永生', 'book', 'default').fuzzy,
  undefined, '三体死神永生 走包含命中《三体》，不是 fuzzy');

console.log('⑦ 歌曲（阈值更高）');
const s1 = S.histResumeShared('晴田', 'song', 'default');
eq(s1 && s1.book, '晴天', '晴田 → 晴天（同音）');
ok(s1 && s1.kind === 'song', 'kind=song');
eq(S.histResumeShared('晴田', 'book', 'default'), null, '书表里查不到《晴天》（kind 隔离）');

console.log('\n' + (fail ? ('❌ 失败 ' + fail + ' 项 / 通过 ' + pass + ' 项') : ('✅ 全部通过（' + pass + ' 项）')));
process.exit(fail ? 1 : 0);
