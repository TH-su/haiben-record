/* 2026-11-28 点検の守り（架空データだけ・サーバーへは何も送らない）
   実行: node tests/audit-guards.test.js
   ・未送信の行列が500件を超えた時、後で送り直せる記録の追加から削り、知らせる（黙って捨てない）
   ・再送の途中は削らない
   ・リンク（#api=）の接続先は、現場端末では使わない・GAS の URL の形だけ・確かめてから使う・印を消す */
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const {makeExtractor}=require('./_extract');
const HTML=fs.readFileSync(path.join(__dirname,'..','haiben-record.html'),'utf8');
const SRC=(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*)<\/script>/.exec(HTML)||[])[1];
const X=makeExtractor(SRC);
let pass=0;const ok=(c,m)=>{assert.ok(c,m);pass++};

/* ── 行列の上限 ── */
function queueCtx(flushing){
  const ctx={q:[],toasts:[],status:[],delays:[],_pqFlushing:flushing,Date,setTimeout:(f,ms)=>{ctx.delays.push(ms);f()}};
  vm.createContext(ctx);
  vm.runInContext(`
    function loadPendingQueue(){return q.slice()}
    function savePendingQueue(n){q=n}
    function showToast(t){toasts.push(t)}
    function apiSetStatus(s,l){status.push(s)}
    ${X.fn('enqueuePending')}`,ctx);
  return ctx;
}
{
  const c=queueCtx(false);
  for(let i=0;i<500;i++)c.q.push({action:i<10?'addRecord':'saveRecord',data:{id:'r'+i}});
  vm.runInContext(`enqueuePending('delRecord',{id:'x'})`,c);
  ok(c.q.length===500,'500件に収める');
  ok(c.q.filter(x=>x.action==='addRecord').length===9,'削るのは記録の追加の古い分から');
  ok(c.q.some(x=>x.action==='delRecord'),'新しい削除は残る');
  ok(c.q.filter(x=>x.action==='saveRecord').length===490,'修正は削らない');
  ok(c.toasts.length===2&&!/修正・削除の一部/.test(c.toasts[0]),'知らせを出し、差し替えられないよう少し後にも出す（修正・削除は失っていない文）');
  ok(c.status.includes('er'),'帯を送れていない側にする');
  ok(c.delays.length===1&&c.delays[0]>2600,'出し直しは、差し替えた知らせが消えた後（2.6秒より後）');
}
{
  const c=queueCtx(false);
  for(let i=0;i<500;i++)c.q.push({action:'saveSched',data:{i}});
  vm.runInContext(`enqueuePending('saveRecord',{id:'y'})`,c);
  ok(c.q.length===500&&c.q[0].data.i===1,'追加が無ければ古い順に削る');
  ok(/修正・削除の一部/.test(c.toasts[0]),'失った時はそう知らせる');
}
{
  const c=queueCtx(true);
  for(let i=0;i<500;i++)c.q.push({action:'saveRecord',data:{i}});
  vm.runInContext(`enqueuePending('saveRecord',{id:'z'})`,c);
  ok(c.q.length===501&&c.toasts.length===0,'再送の途中は削らない（合流で足した分を消さない）');
}
{
  const c=queueCtx(false);
  vm.runInContext(`enqueuePending('saveRecord',{id:'a'})`,c);
  ok(c.q.length===1&&c.toasts.length===0,'少ない時は何も言わない');
}

/* ── リンクの接続先 ── */
function linkCtx({hash,field,confirmAns}){
  const store={};const saved=[];const asked=[];let replaced=null;
  const ctx={
    location:{hash,pathname:'/haiben-record/haiben-record.html',search:''},
    localStorage:{getItem:k=>k==='su_device_role'?(field?'field':null):(store[k]??null),setItem(k,v){store[k]=v},removeItem(k){delete store[k]}},
    sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    window:{confirm:m=>{asked.push(m);return confirmAns}},
    history:{replaceState:(a,b,u)=>{replaced=u}},
    saveApiUrl:u=>saved.push(u),_getCookie:()=>'',_idbGet:()=>({then(){}}),_apiIdbDropOnce:()=>{},   // 2026-11-28 使わなくなった控えの箱を一度だけ消す（ここでは IndexedDB を見ない）
    
    API_KEY:'k',API_KEY_BAK:'k2',API_KEY_BAK2:'k3',API_COOKIE:'c',API_COOKIE_BAK:'c2',API_IDB_KEY:'i',
  };
  vm.createContext(ctx);
  vm.runInContext(X.fn('loadApiUrl'),ctx);
  const u=vm.runInContext('loadApiUrl()',ctx);
  return {u,saved,asked,replaced:()=>replaced};
}
const GAS='https://script.google.com/macros/s/AAAA_test-1/exec';
{
  const r=linkCtx({hash:'#api='+encodeURIComponent(GAS),field:false,confirmAns:true});
  ok(r.u===GAS&&r.asked.length===1,'事務所PCでは確かめてから使う');
  ok(typeof r.replaced()==='string'&&!/api=/.test(r.replaced()),'読んだ後はリンクの印を消す');
}
{
  const r=linkCtx({hash:'#api='+encodeURIComponent(GAS),field:false,confirmAns:false});
  ok(r.u===''&&r.saved.length===0,'キャンセルなら使わない');
}
{
  const r=linkCtx({hash:'#api='+encodeURIComponent(GAS),field:true,confirmAns:true});
  ok(r.u===''&&r.asked.length===0,'現場端末では使わない（聞きもしない）');
}
{
  const r=linkCtx({hash:'#api='+encodeURIComponent('https://example.invalid/x'),field:false,confirmAns:true});
  ok(r.u===''&&r.asked.length===0,'GAS の URL でなければ使わない');
}

{
  const r=linkCtx({hash:'#x=1&api='+encodeURIComponent(GAS)+'&y=2',field:false,confirmAns:true});
  ok(r.u===GAS&&/x=1/.test(r.replaced())&&/y=2/.test(r.replaced())&&!/api=/.test(r.replaced()),'ほかのハッシュの値は残し、api= だけを消す');
}
{
  const c=queueCtx(false);
  for(let i=0;i<500;i++)c.q.push({action:'addRecord',data:{id:i<5?'sys_staffs_snapshot_v1':'r'+i}});
  vm.runInContext(`enqueuePending('saveRecord',{id:'n'})`,c);
  ok(c.q.filter(x=>x.data.id==='sys_staffs_snapshot_v1').length===5,'職員の控えの行は優先して削らない');
}

/* ── 全データの削除で写しも消す ── */
ok(/\['hbcr_v2_bak','hbcr_ls',MASTER_ROSTER_KEY\]\.forEach/.test(SRC),'全データの削除で、記録の予備・名簿の写しも消す');
{
  const i=SRC.indexOf("$('btnClear').addEventListener");const blk=SRC.slice(i,SRC.indexOf('_idbDestroy',i));
  ok(i>0&&!/\[[^\]]*SYS_STAFF_SNAPSHOT_LOCAL_KEY[^\]]*\]\.forEach|removeItem\(SYS_STAFF_SNAPSHOT_LOCAL_KEY/.test(blk),'全データの削除では職員の写しを消さない（同期の時刻が残る間に入院の印を空で配らない）');
}

console.log(`audit-guards: ${pass} 件 合格`);
