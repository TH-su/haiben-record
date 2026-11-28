/* ══════════════════════════════════════════════════════════════════════
   一番外側の関数の名前の重なりを見張る（2026-11-28）
   実行:  node tests/dup-func.test.js
   ──────────────────────────────────────────────────────────────────────
   ★JavaScript は同じ名前の function 宣言が2つあると、あとの定義が黙って勝つ。
     接続先と合言葉の控え（hbcr_api_db）の _idbOpen が、記録の保存の _idbOpen（hbcr_store）に上書きされ、
     控えは一度も働かず、開いた接続も閉じないまま増えていた。同じ形の取り違えを、配信の前に止める。
   ★字句の走査は tests/_extract.js と同じ考え方（文字列・コメント・正規表現の中は数えない）
   ══════════════════════════════════════════════════════════════════════ */
'use strict';
const fs=require('fs'), path=require('path');
const HTML=fs.readFileSync(process.env.HAIBEN_HTML||path.join(__dirname,'..','haiben-record.html'),'utf8');
let fail=0,pass=0;
function ok(c,m,extra){if(c){pass++;console.log('  ✅ '+m)}else{fail++;console.log('  ❌ '+m+(extra!==undefined?'  → '+JSON.stringify(extra).slice(0,400):''))}}

/* 一番外側（波かっこの深さ0）の function 宣言の名前と行を集める */
function topFuncs(src){
  let depth=0,i=0;const top={};
  while(i<src.length){
    const c=src[i];
    if(c==='/'&&src[i+1]==='/'){const n=src.indexOf('\n',i);i=n<0?src.length:n;continue}
    if(c==='/'&&src[i+1]==='*'){const n=src.indexOf('*/',i+2);i=n<0?src.length:n+2;continue}
    if(c==='"'||c==="'"||c==='`'){const q=c;i++;while(i<src.length){if(src[i]==='\\'){i+=2;continue}if(src[i]===q){i++;break}i++}continue}
    if(c==='/'){
      let j=i-1;while(j>=0&&/\s/.test(src[j]))j--;const p=j>=0?src[j]:'';
      if(p===''||'(,=:[!&|?{};+-*%~^<>'.includes(p)){
        i++;let cls=false;
        while(i<src.length){if(src[i]==='\\'){i+=2;continue}if(src[i]==='[')cls=true;else if(src[i]===']')cls=false;else if(src[i]==='/'&&!cls){i++;break}else if(src[i]==='\n')break;i++}
        continue;
      }
    }
    if(c==='{')depth++;else if(c==='}')depth--;
    if(depth===0&&/[\s;}]/.test(src[i-1]||' ')&&!/async\s+$/.test(src.slice(Math.max(0,i-8),i))){
      const m=/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(src.slice(i,i+160));
      if(m){(top[m[1]]=top[m[1]]||[]).push(src.slice(0,i).split('\n').length);i+=m[0].length;continue}
    }
    i++;
  }
  return top;
}

console.log('\n─── 一番外側の関数の名前の重なり ───');
const blocks=[];const re=/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;let mm;
while((mm=re.exec(HTML)))blocks.push(mm[1]);
ok(blocks.length>=1,'画面のスクリプトを読めた（'+blocks.length+' か所）');
const all={};
blocks.forEach(b=>{const t=topFuncs(b);Object.keys(t).forEach(k=>{all[k]=(all[k]||[]).concat(t[k])})});
const n=Object.keys(all).length;
ok(n>300,'一番外側の関数を数えられた（'+n+' 個）＝走査が途中で止まっていない',n);
const dups=Object.entries(all).filter(([k,v])=>v.length>1);
ok(dups.length===0,'同じ名前の関数の定義は無い（あとの定義が黙って勝つ取り違えが無い）',dups);
ok(all._idbOpen&&all._idbOpen.length===1,'記録の保存の _idbOpen は1つだけ（接続先の控えの古い _idbOpen は外した）');
/* 接続先と合言葉の IndexedDB の控え（2026-11-28 代表者の決定で使わない）: 書かない・戻さない・古い箱は一度だけ消す */
const SRC=blocks.join('\n');
ok(!/function _idbSet\(|function _idbGet\(|function _idbDel\(/.test(SRC),'接続先の控えの読み書きの部品は無い（控えから戻す道を作らない）');
/* 2026-11-28 反証の指摘で「消した」の印をやめ、起動のたびに消す形にしたため、印の確かめを替えた */
ok(/function _apiIdbDropOnce\(\)\{[\s\S]{0,500}deleteDatabase\(API_IDB_NAME\)/.test(SRC)&&!/API_IDB_DROP_KEY|hbcr_api_idb_dropped/.test(SRC),'古い控えの箱は、印に頼らず起動のたびに消す（古いタブが作り直しても次の起動で消える）');
ok(!/_apiTokenIdbPending|_setApiSaveEnabled|API_TOKEN_IDB_KEY|API_IDB_STORE/.test(SRC),'外した控えの名残（止めの変数・関数・鍵の名前）が残っていない');
ok(/_apiIdbDropOnce\(\);/.test(SRC.slice(SRC.indexOf('function loadApiUrl'),SRC.indexOf('function clearApiUrl'))),'起動の時（接続先を読む時）に古い控えの箱を消す');

/* 走査そのものの確かめ: わざと重ねた見本で必ず見つける（見張りが空振りしない） */
const sample='function a(){}\nvar s="function a(){}";\n/* function a(){} */\nfunction b(){function a(){}}\nasync function c(){}\nfunction a(){}\n';
const ts=topFuncs(sample);
ok(ts.a&&ts.a.length===2&&ts.b.length===1&&ts.c.length===1,'見本: 一番外側の重なりだけを数え、文字列・コメント・関数の中は数えない',ts);

console.log('\n══════════════════════════════════');
console.log('  ✅ '+pass+' 件  /  ❌ '+fail+' 件');
console.log('══════════════════════════════════');
process.exit(fail?1:0);
