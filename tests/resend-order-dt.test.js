/* 送れなかった古い控えが、同じ記録の新しい操作より後に届かないこと・手で入れた時刻が別の方や後の記録に黙って残らないこと（2026-12-23）
   実行:  node tests/resend-order-dt.test.js　★実物の関数を切り出して動かす（架空の中身だけ） */
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm');
const {makeExtractor}=require('./_extract.js');
const X=makeExtractor(fs.readFileSync(process.env.HAIBEN_HTML||path.join(__dirname,'..','haiben-record.html'),'utf8'));
let fail=0;const ok=(c,m)=>{if(!c)fail++;console.log((c?'  ✅ ':'  ❌ ')+m)};
const tick=()=>new Promise(r=>setTimeout(r,2));
const R=(id,v)=>({record:{id,v}});
function world(pq){
  let store=JSON.stringify(pq||[]);const srv={},pend=[];
  const c={console:{log(){},warn(){},error(){}},Promise,Date,apiUrl:'x',loadPendingQueue:()=>JSON.parse(store),savePendingQueue:q=>{store=JSON.stringify(q)},
    enqueuePending:(a,d)=>{const q=JSON.parse(store);q.push({action:a,data:d});store=JSON.stringify(q)},_wqPersist(){},apiSetStatus(){},showToast(){},isDroppableOnOldGas:()=>false,_recentDelAdd(){},_delRecAdd(){},
    apiPost:(a,d)=>new Promise((res,rej)=>pend.push({ok(){if(d.record)srv[d.record.id]=d.record.v;else delete srv[d.id];res({ok:true})},ng(){rej(new Error('x'))}}))};
  vm.createContext(c);
  vm.runInContext('var _pqFlushing=false,_opSeen={},_writeQ=[],_writeSending=false,_wqCurrent=null;\n'+['_opKey','_pqSupersede','flushPendingQueue','_wqFail','_writeDrain','apiPush'].map(n=>X.fn(n)).join('\n'),c);
  const all=async()=>{while(pend.length){pend.shift().ok();await tick()}};
  return{c,srv,pend,all,left:()=>JSON.parse(store).length};
}
(async()=>{
  let w=world([{action:'addRecord',data:R('x','1')}]);
  w.c.apiPush('saveRecord',R('b','旧'));await tick();w.c.flushPendingQueue();await tick();
  w.pend.shift().ng();await tick();w.c.apiPush('saveRecord',R('b','新'));await tick();await w.all();
  ok(w.srv.b==='新'&&w.srv.x==='1','送信中の古い修正が失敗し、再送の途中に直し直しても、新しい中身が残る');
  w=world([{action:'addRecord',data:R('x','1')}]);
  w.c.apiPush('addRecord',R('b','記録'));await tick();w.c.flushPendingQueue();await tick();
  w.pend.shift().ng();await tick();w.c.apiPush('delRecord',{id:'b'});await tick();await w.all();
  ok(!('b' in w.srv),'同じ場面で取り消した記録は戻らない');
  w=world([{action:'addRecord',data:R('b','旧')},{action:'delRecord',data:{id:'b'}}]);
  w.c.flushPendingQueue();await tick();
  ok(w.pend.length===1,'控えに同じ記録の新しい操作が後ろにある時、古い方は送らない');
  await w.all();ok(!('b' in w.srv)&&w.left()===0,'取り消しだけが届き、控えは空になる');
  w=world([{action:'addRecord',data:R('bad','1')},{action:'addRecord',data:R('c','1')}]);
  w.c.flushPendingQueue();await tick();w.pend.shift().ng();await tick();await w.all();
  ok(w.srv.c==='1'&&w.left()===1,'別の記録は今までどおり届き、失敗した分は控えに残る');

  let now=1e12;const c={ci:{rid:null},editRecId:null,Date:{now:()=>now},$:()=>null};vm.createContext(c);
  vm.runInContext('var _dtManual=false,_dtManualAt=0,_dtManualRid=null,DT_STALE_MS=600000;\n'+['dtManualSet_','dtManualMark_','dtManualStale_'].map(n=>X.fn(n)).join('\n'),c);
  c.ci.rid=1;c.dtManualSet_(true);
  ok(!c.dtManualStale_(1),'同じ方をすぐ記録する時は確かめない');
  ok(c.dtManualStale_(2),'別の方に変えた時は確かめる');
  now+=600000;ok(c.dtManualStale_(1),'10分たった時は確かめる');
  c.editRecId='r';ok(!c.dtManualStale_(1),'修正中は確かめない');
  c.editRecId=null;c.dtManualSet_(false);ok(!c.dtManualStale_(2),'今の時刻へ戻した後は確かめない');
  if(fail){console.log('失敗 '+fail);process.exit(1)}console.log('全部合格');
})();
