'use strict';
/**
 * ★ v1.7.62 播放记录统一折叠 / 来源标签纠正 的纯逻辑回归。
 *
 *   node _tests/hist-fold-1762.js
 *
 * 覆盖：
 *   ① song 折叠：/v1/pos 三连报只留一行；重听复活 done 行、只变时间
 *   ② book 同集跨时间窗折叠（窗口取消）；换集开新行
 *   ③ 晚到的旧集结算原地更新，不把旧集顶回列表头
 *   ④ AlphaPi /ap/play 同书同集两次起播 → 复用一行，结算态清零
 *   ⑤ radio 折叠
 *   ⑥ srcFromUrl 书名兜底全等（歌名包含书名不再误判「在线节目」）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'hist-fold-1762-' + process.pid + '.json');
const DGT = path.join(os.tmpdir(), 'hist-fold-1762-dg-' + process.pid + '.json');
process.env.HIST_FILE = TMP;
process.env.DG_FILE = DGT;
try { fs.unlinkSync(TMP); } catch { /* 本来就没有 */ }
try { fs.unlinkSync(DGT); } catch { /* 本来就没有 */ }

const TEST_DEVS = ['LDYB5AAAA0000', 'F09E9ECB6FBC', 'CCCC55556666'];
fs.writeFileSync(DGT, JSON.stringify({
  ver: 1,
  groups: { default: { name: '默认组', system: true, createdAt: 1, devs: TEST_DEVS.slice() } },
}));

let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, { got: a, want: b });

const req = (mac, ip) => ({
  headers: mac ? { 'x-dev-mac': mac, 'x-dev-name': '测试设备' } : {},
  socket: { remoteAddress: ip || '192.168.2.104' },
  url: '/ap/play',
});

function fresh() {
  delete require.cache[require.resolve('../server.js')];
  return require('../server.js');
}

console.log('\n[1] ldyb5 歌：/v1/pos 三连报只留一行，重听复活');
{
  const S = fresh();
  const dev = 'LDYB5AAAA0000';
  // 起播 / 暂停 / 播完 三次上报（真实场景间隔可以很远）
  S.histDevTouch(dev, 'LDY-B5-0000', { kind: 'song', q: '晴天', title: '晴天', pos: 5 });
  S.histDevTouch(dev, 'LDY-B5-0000', { kind: 'song', q: '晴天', title: '晴天', pos: 120 });
  S.histDevTouch(dev, 'LDY-B5-0000', { kind: 'song', q: '晴天', title: '晴天', pos: 240, done: true });
  let snap = S.histSnapshot();
  const d0 = snap.devices.find(d => d.id === dev);
  eq(d0.list.length, 1, '三次上报只有一行（旧版 song 无折叠 = 3 行）');
  eq(d0.list[0].pos, 240, '结算 pos 只升不降');
  eq(d0.list[0].done, true, '播完标 done');
  // 过后再听同一首：复活，仍然一行
  S.histDevTouch(dev, 'LDY-B5-0000', { kind: 'song', q: '晴天', title: '晴天', pos: 8 });
  snap = S.histSnapshot();
  const d1 = snap.devices.find(d => d.id === dev);
  eq(d1.list.length, 1, '重听同一首仍是一行（只变时间）');
  eq(d1.list[0].done, false, '重听复活 done 行');
  eq(d1.list[0].pos, 8, '位置跟随新上报');
  // 换一首 → 新行
  S.histDevTouch(dev, 'LDY-B5-0000', { kind: 'song', q: '稻香', title: '稻香', pos: 3 });
  snap = S.histSnapshot();
  const d2 = snap.devices.find(d => d.id === dev);
  eq(d2.list.length, 2, '换歌才开新行');
  eq(d2.list[0].q, '稻香', '新行在列表头');
}

console.log('\n[2] book 同集跨时间窗折叠、换集开新行');
{
  const S = fresh();
  const dev = 'F09E9ECB6FBC';
  S.histDevTouch(dev, 'R1', { kind: 'book', q: '遮天', title: '第12集', ep: 12, pos: 300 });
  // 手动把旧行 ts 拨回 20 分钟前 —— 旧版 3 分钟窗会因此开新行
  const d = S.histLoad().devices[dev];
  d.list[0].ts = Date.now() - 20 * 60 * 1000;
  S.histFlush();
  S.histDevTouch(dev, 'R1', { kind: 'book', q: '遮天', title: '第12集', ep: 12, pos: 330 });
  let snap = S.histSnapshot();
  let dd = snap.devices.find(x => x.id === dev);
  eq(dd.list.length, 1, '同书同集跨 20 分钟仍是一行（窗口取消）');
  eq(dd.list[0].pos, 330, '位置原地更新');
  // 换集
  S.histDevTouch(dev, 'R1', { kind: 'book', q: '遮天', title: '第13集', ep: 13, pos: 10 });
  snap = S.histSnapshot();
  dd = snap.devices.find(x => x.id === dev);
  eq(dd.list.length, 2, '换集开新行');
  eq(dd.list[0].ep, 13, '新集在列表头');
}

console.log('\n[3] 晚到的旧集结算不顶回列表头');
{
  const S = fresh();
  const dev = 'F09E9ECB6FBC';
  S.histDevTouch(dev, 'R1', { kind: 'book', q: '遮天', ep: 12, title: '第12集', pos: 600 });
  S.histDevTouch(dev, 'R1', { kind: 'book', q: '遮天', ep: 13, title: '第13集', pos: 30 });
  // 旧集（ep12）的结算晚到
  S.histDevTouch(dev, 'R1', { kind: 'book', q: '遮天', ep: 12, title: '第12集', pos: 620, done: true });
  const snap = S.histSnapshot();
  const dd = snap.devices.find(x => x.id === dev);
  eq(dd.list.length, 2, '结算并入旧集行，不新增假记录');
  eq(dd.list[0].ep, 13, '列表头仍是正在听的新集');
  const old = dd.list.find(x => x.ep === 12);
  eq(old.done, true, '旧集行原地标 done');
  eq(old.pos, 620, '旧集结算位置落账');
}

console.log('\n[4] AlphaPi /ap/play 同书同集两次起播复用一行');
{
  const S = fresh();
  const stem = req('CCCC55556666');
  const e1 = S.histStart(stem, { kind: 'book', q: '三体', book: '三体', ep: 5, off: 300, title: '第5集' });
  S.histEnd(e1, 200);           // 播了 200s，done=true
  const e2 = S.histStart(stem, { kind: 'book', q: '三体', book: '三体', ep: 5, off: 0, title: '第5集' });
  ok(e1 === e2 || e2.id === e1.id, '同书同集起播复用同一行', { e1: e1 && e1.id, e2: e2 && e2.id });
  eq(e2.done, false, '结算态清零（这是一场新播放）');
  eq(e2.off, 0, '起播点跟随本次');
  const snap = S.histSnapshot();
  const dd = snap.devices.find(x => x.id === 'CCCC55556666');
  eq(dd.list.length, 1, '设备列表只有一行');
  // /pos 心跳（histDevTouch 同口径）继续写这一行
  S.histDevTouch('CCCC55556666', 'STEM', { kind: 'book', q: '三体', ep: 5, pos: 45 });
  const snap2 = S.histSnapshot();
  eq(snap2.devices.find(x => x.id === 'CCCC55556666').list.length, 1, '心跳后仍是一行');
}

console.log('\n[5] radio 折叠');
{
  const S = fresh();
  const dev = 'LDYB5AAAA0000';
  S.histDevTouch(dev, 'R', { kind: 'radio', q: '中国之声', title: 'CNR-1', pos: 60 });
  const d = S.histLoad().devices[dev];
  d.list[0].ts = Date.now() - 40 * 60 * 1000;   // 40 分钟前（旧 30 分钟窗会开新行）
  S.histFlush();
  S.histDevTouch(dev, 'R', { kind: 'radio', q: '中国之声', title: 'CNR-1', pos: 3600 });
  const snap = S.histSnapshot();
  eq(snap.devices.find(x => x.id === dev).list.length, 1, '同台名跨 40 分钟仍是一行');
}

console.log('\n[6] srcFromUrl 书名兜底全等（歌名不再误判成节目）');
{
  const S = fresh();
  const books = [{ book: '道诡异仙', source: 'kw', list: [{ rid: 'bookrid1', title: '第1集' }] }];
  // 歌名包含书名 —— 旧版双向包含会误判 online_program
  const r1 = S.srcFromUrl('http://cdn.example.com/audio/1001.mp3', '道诡异仙主题曲', [], books);
  eq(r1.src, '', '歌名包含书名 ≠ 节目（旧版误判）');
  // 完全相等才算
  const r2 = S.srcFromUrl('http://cdn.example.com/audio/1002.mp3', '道诡异仙', [], books);
  eq(r2.src, 'online_program', '书名全等仍认得出来');
  // /r/ rid 命中缓存书目照旧
  const r3 = S.srcFromUrl('http://nas:8100/r/kw/bookrid1', '', [], books);
  eq(r3.src, 'online_program', 'rid 反查命中缓存书目照旧');
  const r4 = S.srcFromUrl('http://nas:8100/r/kw/unknownrid', '', [], books);
  eq(r4.src, 'online_music', '未命中书目 = 在线音乐');
}

console.log('\n=== v1.7.62 折叠回归：' + (fail ? fail + ' 项失败' : '全部通过（' + pass + ' 项）') + ' ===');
process.exit(fail ? 1 : 0);
