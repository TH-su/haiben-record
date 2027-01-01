/* ══════════════════════════════════════════════════════════════════════
   ほかのアプリを開く右上の丸（care-tools の共通部品 su-appnav.js・2026-12-26 本人指示）の読み込みの行の検証
   実行:  node tests/appnav.test.js
   守ること:
     1 読み込みの行は1本だけ・同じサイトの隣のフォルダ（../care-tools/）から・版の文字つき・defer
     2 本体のスクリプトより前にある（試験は本体を「src の無い最初のスクリプトの始まりから最後のスクリプトの終わりまで」で
       切り出すので、後ろに足すと本体に混ざる）
     3 この画面から読む src つきのスクリプトは、隣のフォルダの決まった2本（su-appnav.js・su-undo.js）だけ（外の配信元のスクリプトを読まない）
     4 CSP は緩めていない（script-src は 'self' と指紋だけ・外の配信元を足していない）
   ★haiben-record.html の実物を読む（写経しない）。
   ══════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path');
const HTML = fs.readFileSync(process.env.HAIBEN_HTML || path.join(__dirname, '..', 'haiben-record.html'), 'utf8');

let pass = 0, fail = 0;
function t(n, c, e) { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (e !== undefined ? '  → ' + JSON.stringify(e).slice(0, 400) : '')); } }

/* コメントの中の字を数えない */
const BARE = HTML.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
const tags = [];
BARE.replace(/<script\b([^>]*)>/g, (m, a, i) => { tags.push({ attrs: a, at: i }); return m; });
const withSrc = tags.filter((x) => /\bsrc\s*=/.test(x.attrs));
const nav = withSrc.filter((x) => /su-appnav\.js/.test(x.attrs));

console.log('\n─── 丸の読み込みの行 ───');
t('読み込みの行は1本だけ', nav.length === 1, nav.length);
const a = nav.length ? nav[0].attrs : '';
t('同じサイトの隣のフォルダから・版の文字つき', /\bsrc="\.\.\/care-tools\/su-appnav\.js\?v=\d{4}-\d{2}-\d{2}(\.\d+)?"/.test(a), a);
t('defer が付いている（読み込みを待たずに画面を組み立てる）', /(^|\s)defer(\s|=|$)/.test(a), a);
t('async・type・integrity・crossorigin を付けていない', !/\b(async|type|integrity|crossorigin)\b/.test(a), a);

console.log('\n─── 本体のスクリプトとの並び ───');
const inline = tags.filter((x) => !/\bsrc\s*=/.test(x.attrs));
t('本体のスクリプトがある', inline.length >= 1, inline.length);
t('丸の行は、本体の最初のスクリプトより前にある', nav.length === 1 && inline.length >= 1 && nav[0].at < inline[0].at, [nav[0] && nav[0].at, inline[0] && inline[0].at]);
const SRC = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*)<\/script>/.exec(HTML)[1];
t('試験の切り出す本体に、丸の行が混ざらない', SRC.indexOf('su-appnav') < 0);

console.log('\n─── 外のスクリプト・CSP ───');
const srcs = withSrc.map((x) => (/\bsrc="([^"]*)"/.exec(x.attrs) || [])[1] || '');
t('src つきのスクリプトは、隣のフォルダの決まった2本（丸・Command＋Z）だけ', srcs.length === 2 && ['su-appnav.js', 'su-undo.js'].every((f) => srcs.filter((s) => s.split('?')[0] === '../care-tools/' + f).length === 1), srcs);
const csp = /<meta[^>]+http-equiv="Content-Security-Policy"[^>]+content="([^"]+)"/.exec(HTML);
const ss = csp ? (/(?:^|;)\s*script-src\s+([^;]+)/.exec(csp[1]) || [])[1] || '' : '';
t('CSP がある', !!csp);
t("script-src は 'self' と指紋だけ（外の配信元・'unsafe-inline'・'unsafe-eval' を足していない）",
  ss.split(/\s+/).filter(Boolean).every((v) => v === "'self'" || /^'sha(256|384|512)-[A-Za-z0-9+/=]+'$/.test(v)) && /'self'/.test(ss), ss.slice(0, 200));

console.log('\n結果: 成功 ' + pass + ' / 失敗 ' + fail);
process.exit(fail ? 1 : 0);
