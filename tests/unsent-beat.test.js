/* 送信待ちが24時間以上残っている事の知らせ（2027-01-01 代表者の決定・care-backend 統合 0296）の検証
   実行:  node tests/unsent-beat.test.js
   ★実物のソースから関数を切り出して評価する（写経しない）。架空のデータだけを使う。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const HTML = fs.readFileSync(process.env.HAIBEN_HTML || path.join(__dirname, '..', 'haiben-record.html'), 'utf8');
const SRC = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*)<\/script>/.exec(HTML)[1];
const X = require('./_extract.js').makeExtractor(SRC);
let pass = 0, fail = 0;
function t(n, c, e) { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : '')); } }
function list(raw, deny) {
  const wrote = [];
  const ctx = { JSON, Array, console: { warn() {} }, PQ_KEY: 'hbcr_pq', COMPRESS_MAGIC: '\u0001LZ', LZString: { decompressFromUTF16: (v) => (v === 'ok' ? '[{"action":"addRecord","at":5,"data":{}}]' : null) },
    localStorage: { getItem: (k) => { if (deny) throw new Error('x'); return k === 'hbcr_pq' ? raw : null; }, setItem: (k) => wrote.push(k), removeItem: (k) => wrote.push(k) } };
  vm.createContext(ctx);
  vm.runInContext(X.fn('_storageGet') + '\n' + X.fn('hbUnsentList_') + '\nthis.r=hbUnsentList_();', ctx);
  return { r: JSON.parse(JSON.stringify(ctx.r)), wrote };
}
const NAME = '見本 甲';
let v = list(JSON.stringify([{ action: 'addRecord', at: 1000, data: { name: NAME, notes: '架空の記録' } }, { action: 'saveRecord', at: 2000, data: {} }, { action: 'saveSched', data: {} }]));
t('渡すのは1件ずつの時刻だけ（氏名・記録・種類は渡さない・時刻の無い物は数えない）', JSON.stringify(v.r) === '{"ats":[1000,2000],"bad":false}', v.r);
t('控えを書き換えない・消さない', v.wrote.length === 0);
t('控えが無い時は0件', JSON.stringify(list(null).r) === '{"ats":[],"bad":false}');
t('縮めて残した控えも読む', JSON.stringify(list('\u0001LZok').r) === '{"ats":[5],"bad":false}');
t('控えがあるのに読めない時は bad（無くなったと知らせない）', list('{壊れた').r.bad === true && list('\u0001LZng').r.bad === true && list('{"a":1}').r.bad === true && list(null, true).r.bad === true);
t('数え方を care-tools の部品が読む名前で置く', SRC.includes("window.SUUnsentSource={app:'hb',list:hbUnsentList_};"));
t('この画面からは送らない（送るのは care-tools の部品だけ）', !/device_unsent|\bun:/.test(SRC));
t('部品を運ぶ右上の丸の部品を読んでいる', /<script defer src="\.\.\/care-tools\/su-appnav\.js\?v=/.test(HTML));
{
  const T0 = Date.now() - 50 * 3600000;
  const store = { hbcr_wq: JSON.stringify([{ action: 'addRecord', data: { record: { id: 'x1' } }, at: T0 }, { action: 'addRecord', data: { record: { id: 'x2' } } }]) };
  let saved = null;
  const ctx = { JSON, Array, Date, console: { log() {}, warn() {} }, WQ_KEY: 'hbcr_wq', _pqFlushing: false, _storageGet: (k) => store[k] || null, loadPendingQueue: () => (saved || []).slice(), savePendingQueue: (q) => { saved = q; }, localStorage: { removeItem: (k) => { delete store[k]; } } };
  vm.createContext(ctx);
  vm.runInContext(X.fn('enqueuePending') + '\n' + X.fn('recoverWriteQueue') + '\nrecoverWriteQueue();', ctx);
  t('送信中に閉じた分を回収しても、最初に積んだ時刻のまま（時刻の無い前の形は今の時刻）', saved.length === 2 && saved[0].at === T0 && Math.abs(saved[1].at - Date.now()) < 5000, saved);
}
console.log('\n合格 ' + pass + ' / 不合格 ' + fail);
process.exit(fail ? 1 : 0);
