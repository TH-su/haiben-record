/* ══════════════════════════════════════════════════════════════════════
   Command＋Z（Windows は Ctrl＋Z）で「取り消す」を押す（care-tools の共通部品 su-undo.js・2027-01-01 本人指示）の受け渡しの検証
   実行:  node tests/undo-key.test.js
   守ること:
     1 読み込みの行は1本だけ・隣のフォルダ（../care-tools/）から・版の文字つき・defer・本体のスクリプトより前
     2 帯を出すたびに「新しく出た物」と部品へ知らせる（帯の要素は使い回しなので、知らせないと2件目からキーが効かない）
     3 部品が読めない時・renew の無い版の時も、帯の文・「取り消す」・8秒は今までどおり
   本物のキーとマウスでの通しは tests/undo-browser.test.mjs（手元の Chrome を使うので公開しない）。
   ★haiben-record.html の実物を読む（写経しない）。
   ══════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { makeExtractor } = require('./_extract.js');
const HTML = fs.readFileSync(process.env.HAIBEN_HTML || path.join(__dirname, '..', 'haiben-record.html'), 'utf8');

let pass = 0, fail = 0;
function t(n, c, e) { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (e !== undefined ? '  → ' + JSON.stringify(e).slice(0, 400) : '')); } }

console.log('\n─── 読み込みの行 ───');
const BARE = HTML.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
const tags = [];
BARE.replace(/<script\b([^>]*)>/g, (m, a, i) => { tags.push({ attrs: a, at: i }); return m; });
const mine = tags.filter((x) => /su-undo\.js/.test(x.attrs)), body = tags.find((x) => !/\bsrc\s*=/.test(x.attrs));
const a = mine.length ? mine[0].attrs : '';
const attr = (n) => (new RegExp('(?:^|\\s)' + n + '="([^"]*)"').exec(a) || [])[1];
t('読み込みの行は1本だけ', mine.length === 1, mine.length);
t('隣のフォルダから・版の文字つき', /^\.\.\/care-tools\/su-undo\.js\?v=\d{4}-\d{2}-\d{2}(\.\d+)?$/.test(attr('src') || ''), a);
t('defer が付いている', /(^|\s)defer(\s|$)/.test(a), a);
t('本体のスクリプトより前にある', mine.length === 1 && mine[0].at < body.at);
t('押すのは帯の「取り消す」だけ（カンマで2つ目を足していない）', /#undoBtn$/.test(attr('data-undo') || '') && !/,/.test(attr('data-undo') || ''), attr('data-undo'));
t('窓（.mo.on）が開いている間は指さない書き方になっている（帯は窓より手前に出るので、#undoBtn だけだと窓の上から取り消せてしまう）', /:not\(:has\(\.mo\.on\)\)/.test(attr('data-undo') || ''), attr('data-undo'));
t('直前の1件だけの帯なので data-undo-fresh にも書いてある', attr('data-undo-fresh') === '#undoBtn', attr('data-undo-fresh'));

console.log('\n─── 帯を出す時の受け渡し ───');
const ex = makeExtractor(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*)<\/script>/.exec(HTML)[1]);
function page(SUUndo) {
  const mk = () => ({ hidden: true, textContent: '', style: {}, classList: { contains: () => false, remove() {} } });
  const els = { undoBar: mk(), undoMsg: mk(), undoBtn: mk(), toast: mk() }, timers = [];
  const c = { $: (id) => els[id] || null, showToast() {}, getComputedStyle: () => ({ position: 'static' }), setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout() {} };
  c.window = c;
  if (SUUndo) c.SUUndo = SUUndo;
  vm.createContext(c);
  vm.runInContext([ex.varDecl('UNDO_MS'), ex.fn('showUndo'), ex.fn('hideUndo')].join('\n'), c);
  return { c, els, timers };
}
{
  const got = [], w = page({ renew(el) { got.push(el); } });
  w.c.showUndo('架空の記録1', () => {}); w.c.showUndo('架空の記録2', () => {});
  t('帯を出すたびに、「取り消す」のボタンを部品へ知らせる（2回出せば2回）', got.length === 2 && got.every((e) => e === w.els.undoBtn), got.length);
}
for (const [name, su] of [['部品が無い', null], ['renew の無い版の部品の', {}]]) {
  const w = page(su); let err = '';
  try { w.c.showUndo('架空の記録', () => {}); } catch (e) { err = String(e); }
  t(name + '時も、帯の文・表示・8秒は今までどおり', !err && w.els.undoMsg.textContent === '架空の記録' && w.els.undoBar.hidden === false && w.timers.length === 1 && w.timers[0].ms === 8000, err);
  if (w.timers[0]) w.timers[0].f();
  t(name + '時も、8秒たつと帯が消える', w.els.undoBar.hidden === true);
}

console.log('\n結果: 成功 ' + pass + ' / 失敗 ' + fail);
process.exit(fail ? 1 : 0);
