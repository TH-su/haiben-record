/* ══════════════════════════════════════════════════════════════════════
   段階の受け取り（2026-11-28）の検証: 記録の無い端末の起動で、直近の窓が入った時点で幕を外し、残りは裏で受け取る
   実行:  node tests/staged-catchup.test.js
   ──────────────────────────────────────────────────────────────────────
   ★画面の実物（syncFromAPI・verifyByDigest・syncCatchUp・段階の部品・lastR・autoLockSafe・帳票の入口ほか）を切り出し、
     通信だけを実物の GAS（gas/haiben-api.gs を _gas-ctx.js で動かしたもの）へつなぐ。判定ロジックを写経しない。
   ★記録はすべて合成データ。実在の氏名・記録は使わない（入居者は「入居者甲」型・職員は「職員甲」型）。
   ══════════════════════════════════════════════════════════════════════ */
'use strict';
/* この画面は日本時間の端末で使う。試験の合成データは日本時間の日付で作るので、回す環境（CI は UTC）の時刻帯で
   「今日」がずれないよう、日付を作る前に時刻帯を日本時間に固定する（日付が変わる前後の時間でも同じ結果にする） */
process.env.TZ='Asia/Tokyo';
const fs=require('fs'), path=require('path'), vm=require('vm');
const {makeExtractor}=require('./_extract');
const {makeGasCtx, REC_HEADERS_FULL}=require('./_gas-ctx');

const ROOT=path.join(__dirname,'..');
const GAS=fs.readFileSync(process.env.HAIBEN_GAS||path.join(ROOT,'gas','haiben-api.gs'),'utf8');
const HTML=fs.readFileSync(process.env.HAIBEN_HTML||path.join(ROOT,'haiben-record.html'),'utf8');
const SRC=(function(){const m=/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*)<\/script>/.exec(HTML);
  if(!m)throw new Error('script ブロックが見つかりません');return m[1]})();
const X=makeExtractor(SRC);

let fail=0,pass=0;
function ok(c,m,extra){if(c){pass++;console.log('  ✅ '+m)}else{fail++;console.log('  ❌ '+m+(extra!==undefined?'  → '+JSON.stringify(extra).slice(0,400):''))}}
function head(t){console.log('\n─── '+t+' ───')}
const DAY=86400000, pad=n=>('0'+n).slice(-2);
function ymdJst(t){const d=new Date(t+9*3600000);return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())}
function ymdLocal(t){const d=new Date(t);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}

/* 盤面（架空）: days 日ぶん・1日 perDay 件＋職員の一覧の控え（250日前） */
const SNAP_ID='sys_staffs_snapshot_v1', SNAP_MARK='_SYS_STAFFS_SNAPSHOT_';
function makeBoard(days,perDay){
  const sheet=[REC_HEADERS_FULL.slice()];
  const now=Date.now(); let n=0;
  for(let d=days-1;d>=0;d--){
    for(let k=0;k<perDay;k++){
      // 夜の0時すぎに流しても前の日へはみ出さない（はみ出すと日数と並びが変わり、その時間だけ落ちた・2027-01-01）
      const back=(k%20)*600000+60000, since=(now+9*3600000)%DAY;
      const t=now-d*DAY-(back<=since?back:Math.floor(since*(k+1)/(perDay+1))), ds=ymdJst(t);
      const row={id:'r'+(1700000000000+n),residentId:(n%6)+1,date:ds,time:'10:00',datetime:ds+'T10:00',type:(n%3?'urine':'stool'),
        urineAmt:'中',consistency:'普通',notes:'',staff:'職員甲',createdAt:new Date(t).toISOString(),updatedAt:new Date(t).toISOString()};
      sheet.push(REC_HEADERS_FULL.map(h=>row[h]===undefined?'':row[h]));n++;
    }
  }
  const t=now-250*DAY, ds=ymdJst(t);
  const payload=JSON.stringify({_mark:'__SYS_STAFFS_SNAPSHOT__',staffs:[{n:'職員甲',a:1,o:0}],hosps:[],ts:t});
  const row={id:SNAP_ID,residentId:1,date:ds,time:'00:00',datetime:ds+'T00:00',type:'laxative',medicine:SNAP_MARK,notes:payload,
    createdAt:new Date(t).toISOString(),updatedAt:new Date(t).toISOString()};
  sheet.splice(1+Math.floor(sheet.length/3),0,REC_HEADERS_FULL.map(h=>row[h]===undefined?'':row[h]));
  return sheet;
}
const rowObj=r=>{const o={};REC_HEADERS_FULL.forEach((h,i)=>{o[h]=r[i]});return o};

function makeServer(src,sheet,opts){
  opts=opts||{};
  const ctx=makeGasCtx(src,sheet,{writable:false,sheets:{Deleted:opts.delSheet||[['id','deletedAt','date']]},config:opts.config,
    residents:[{id:1,name:'入居者甲',room:'101',active:true},{id:2,name:'入居者乙',room:'102',active:true}]});
  const calls=[];
  function post(bodyStr){
    const body=JSON.parse(bodyStr);
    let s=ctx.doPost({postData:{contents:bodyStr}}).getContent();
    if(opts.old7&&body.action==='digest'){const j=JSON.parse(s);delete j.getDaysMax;s=JSON.stringify(j)}   // getDaysMax を返さない版（7日刻み）
    calls.push({action:body.action,body:body,full:body.action==='getAll'&&!(body.since>0)});
    return s;
  }
  return {ctx,post,calls};
}

/* 画面の実物を切り出した端末 */
function makeDevice(server,init){
  init=init||{};
  const mem=Object.assign({},init.ls||{});
  const log={toasts:[],ld:[],markFull:0,roster:0,ev:[],render:[]};
  const sb={console:{log(){},warn(){},error(){}},Promise,JSON,Object,Array,String,Number,Math,Date,RegExp,isNaN,setTimeout,clearTimeout,
    window:{},
    localStorage:{getItem(k){return k in mem?mem[k]:null},setItem(k,v){mem[k]=String(v)},removeItem(k){delete mem[k]}}};
  vm.createContext(sb);
  const pieces=[
    X.varDecl('_syncInFlight'),X.varDecl('HEAL_INTERVAL_MS'),X.varDecl('_healOkAt'),X.fn('syncFromAPI'),
    X.varDecl('_healDigestWanted'),X.varDecl('HEAL_DAYS'),X.fn('_hbHealFrom'),X.fn('_healByDigest'),X.varDecl('HEAL_V2_KEY'),X.varDecl('_healDigestV2'),X.fn('apiGet'),
    X.varDecl('SYNC_OVERLAP_MS'),X.fn('_cursorFromResponse'),X.varDecl('LAST_SYNC_KEY'),X.fn('_getLastSyncTs'),X.fn('_setLastSyncTs'),
    X.varDecl('LAST_FULL_KEY'),X.varDecl('FULL_SYNC_INTERVAL_MS'),X.fn('_needFullSync'),
    X.varDecl('HB_DIGEST_CHUNK'),X.varDecl('_verifyBusy'),X.fn('_hbIdHash32'),X.fn('_hbKeepFrom'),X.fn('_hbDigestLocal'),X.fn('_hbTsGas'),X.fn('_hbDigestDiff'),
    X.varDecl('_verifyP'),X.fn('verifyByDigest'),X.fn('_hbDigestFetch'),X.fn('_verifyByDigestRun'),
    X.varDecl('_catchUpP'),X.varDecl('_catchUpLoaderOn'),X.fn('_hbUnknownAction'),X.fn('_hbTodayYmd'),X.fn('syncCatchUp'),X.fn('_syncCatchUpRun'),
    X.varDecl('_hbBackfill'),X.varDecl('HIST_PARTIAL_KEY'),X.fn('hbHistMarkLoad_'),X.fn('hbHistMarkSet_'),X.fn('hbHistMarkIfEmpty_'),X.fn('hbHistRunning_'),X.fn('hbBackfillBusyDeny_'),X.fn('hbCatchUpDoneRender_'),X.fn('hbCatchUpFailRender_'),X.fn('hbBackfillOn_'),X.fn('hbHistPartial_'),X.fn('hbStageW_'),X.fn('hbStageFrom_'),X.fn('_hbStageDays_'),X.fn('hbBackfillSet_'),X.fn('hbBackfillBand_'),X.fn('hbStageRender_'),X.fn('hbBackfillDeny_'),
    X.varDecl('DATEFIX_HEAL_KEY'),X.varDecl('_dateHealNeeded'),
    X.fn('toNum'),X.varDecl('RECENT_DEL_MS'),X.varDecl('_recentDel'),X.fn('_recentDelHas'),
    X.varDecl('SYS_STAFF_SNAPSHOT_ID'),X.varDecl('SYS_STAFF_SNAPSHOT_MARKER'),X.fn('isUserRec'),X.fn('_findStaffSnapshot'),
    X.fn('autoLockSafe'),X.varDecl('WQ_KEY'),X.fn('refreshView'),X.fn('_markFullSync').replace('function _markFullSync','function _markFullSyncReal')
  ];
  vm.runInContext(pieces.join('\n'),sb);
  const delIds={};
  const band={hidden:true}, bandMsg={textContent:''};
  const screen={id:init.screen||'sc-board'};
  Object.assign(sb,{
    apiUrl:'https://script.google.com/macros/s/kakuu/exec',apiToken:'',_schedHealNeeded:false,_linkDropN:0,
    _writeQ:[],_wqCurrent:null,loadPendingQueue:()=>[],_storageGet:()=>null,
    D:{residents:init.residents||[{id:1,name:'入居者甲',room:'101'},{id:2,name:'入居者乙',room:'102'}],records:init.records||[],cfg:init.cfg||{stoolDangerD:3}},
    ldShow:m=>{log.ld.push('show:'+m);log.ev.push('show')},ldHide:()=>{log.ld.push('hide');log.ev.push('hide')},apiSetStatus:()=>{},
    _markFullSync:()=>{log.markFull++;sb._markFullSyncReal()},
    _bumpResIdHw:()=>{},_normNameX:x=>String(x||''),
    extractStaffsFromCfg:()=>0,cleanData:()=>{},save:()=>{},saveApiUrl:()=>{},flushPendingQueue:()=>{},
    apiPush:(a,d)=>{sb._writeQ.push({action:a,data:d})},
    _delRecHas:id=>!!delIds[String(id)],_delRecAddMany:ids=>{ids.forEach(i=>{delIds[String(i)]=1})},
    syncMasterRoster:()=>{log.roster++},
    showToast:m=>{log.toasts.push(m)},
    _localKeepDays:()=>init.keepFromCfg?(Number(sb.D.cfg&&sb.D.cfg.localKeepDays)||180):(init.keepDays||180),   // keepFromCfg＝実物と同じく設定の値を読む
    hbMasterPending:false,hbApplyMasterIdParam:()=>{},
    buildResSel:()=>{log.render.push('resSel')},renderCfg:()=>{log.render.push('cfg')},
    renderBoard:()=>{
      log.render.push('board');log.ev.push('render');
      /* 幕を外した時点の手元: 記録の日・照合済みの印 */
      log.atLift={days:new Set(sb.D.records.filter(r=>!/^sys_/.test(String(r.id))).map(r=>String(r.date).slice(0,10))),
        lastFull:mem.hbcr_last_full_ts,markFull:log.markFull,bf:sb._hbBackfill?Object.assign({},sb._hbBackfill):null,lockSafe:sb.autoLockSafe(),
        band:!band.hidden,bandMsg:bandMsg.textContent};
    },
    renderTL:()=>{log.render.push('tl')},tlRenderKeepScroll:()=>{log.render.push('tlKeep')},$:()=>null,_locked:false,
    layoutStickyTops:()=>{},refitBoxes:()=>{},
    document:{getElementById:id=>id==='hbBackfill'?band:id==='hbBackfillMsg'?bandMsg:null,querySelector:()=>screen},
    fetchTO:async(url,o)=>{
      const body=JSON.parse(o.body);
      /* init.net（2026-11-28）: 要求を出した時と答えが届いた時を分けて記録し、答えを遅らせる（同時に出ているかを見るため）。
         サーバーが読むのは答えを返す直前（before で読む前に盤面を変えられる） */
      if(init.net){
        const tag=body.action+(body.action==='getDays'?':'+body.days.length:'');
        log.ev.push('req:'+tag);
        await new Promise(r=>setTimeout(r,(init.net.delay&&init.net.delay(body))||5));
        if(init.net.fail&&init.net.fail(body)){log.ev.push('err:'+tag);throw new Error('offline（試験で切った）')}
        if(init.net.before)init.net.before(body);
        const s=server.post(o.body);log.ev.push('res:'+tag);
        return{ok:true,json:async()=>JSON.parse(s)}
      }
      if(init.failGetDaysAfter!=null&&body.action==='getDays'){
        sb.__gd=(sb.__gd||0)+1;
        if(sb.__gd>init.failGetDaysAfter)throw new Error('offline（試験で切った）');
      }
      const s=server.post(o.body);return{ok:true,json:async()=>JSON.parse(s)}
    }
  });
  return {sb,log,mem,band,bandMsg,delIds};
}
const localDiff=(dev,server)=>{
  const from=dev.sb._hbKeepFrom();
  const srv=JSON.parse(server.ctx.doPost({postData:{contents:JSON.stringify({action:'digest',from:from})}}).getContent());
  return dev.sb._hbDigestDiff(srv.days,dev.sb._hbDigestLocal(from,dev.sb.D.records),from);
};

(async function main(){
/* 未処理の Promise 拒否を最初から数える（先に始めた digest を待たずに抜ける道で出ないことを、下の 9 で確かめる） */
let unhandled=0;process.on('unhandledRejection',()=>{unhandled++});

/* ════════ 1〜3. 記録の無い端末の起動（stage）: 新しい日から・窓で幕を外す・照合済みの印は最後だけ ════════ */
head('1〜3. 記録の無い端末の起動の追いつき（stage）');
{
  const sheet=makeBoard(200,8);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv);
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true,'追いつきが成功する',dev.log.toasts);
  const gd=srv.calls.filter(c=>c.action==='getDays');
  const today=ymdLocal(Date.now());
  // 2026-11-28 1本目を窓に広げたため期待値を変えた
  const winWant=[];for(let k=0;k<=14;k++)winWant.push(ymdLocal(Date.now()-k*DAY));
  ok(gd.length>=3&&winWant[14]===dev.sb.hbStageFrom_()&&JSON.stringify(gd[0].body.days)===JSON.stringify(winWant)&&gd[0].body.sys===true&&winWant[0]===today,
    '最初の1本は今日から hbStageFrom_() の日（'+winWant[14]+'）までの15日・新しい順・職員の一覧の控えつき',gd[0]&&gd[0].body);
  const chunks=gd.slice(1).map(c=>c.body.days);
  const desc=chunks.every(ds=>ds.every((d,i)=>i===0||ds[i-1]>d));
  const across=chunks.every((ds,i)=>i===0||chunks[i-1][chunks[i-1].length-1]>ds[0]);
  ok(desc&&across,'(1) 取り直しは新しい日から古い日へ進む（本の中も本どうしも降順）',chunks.map(ds=>ds[0]+'..'+ds[ds.length-1]));
  // 2026-11-28 1本目を窓に広げたため期待値を変えた
  const preWin=ymdLocal(Date.now()-15*DAY);
  ok(chunks[0][0]===preWin&&chunks.every(ds=>ds.every(d=>d<dev.sb.hbStageFrom_())),'(1) 照合の最初の本は窓より前の日（'+preWin+'）から始まり、窓の日は取り直さない',chunks.map(ds=>ds[0]));
  // (2)
  const ev=dev.log.ev, iR=ev.indexOf('render'), iH=ev.lastIndexOf('hide',iR);
  ok(iR>0&&iH>=0&&iH<iR,'(2) 幕を外してから描き直す',ev);
  ok(ev.slice(iR).indexOf('show')<0,'(2) 幕を外した後は幕を出さない（ldShow を呼ばない）',ev);
  ok(dev.log.ld.filter(x=>x==='hide').length===1,'(2) 幕を閉じるのは1回だけ（最後の finally で閉じ直さない）',dev.log.ld);
  const W=dev.sb.hbStageW_(), from=dev.sb.hbStageFrom_();
  ok(W===14,'窓の日数は既定（危険3日）で14日',W);
  const want=new Set(sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)&&o.date>=from).map(o=>o.date));
  const at=dev.log.atLift||{days:new Set()};
  ok([...want].every(d=>at.days.has(d)),'(2) 幕を外した時点で、今日から'+W+'日前（'+from+'）までの日が全部手元にある',[...want].filter(d=>!at.days.has(d)));
  ok(gd.length-1>=2&&chunks[0].length===31,'(2) 新しい GAS（31日ずつ）では最初の1本で外れる',chunks.map(c=>c.length));
  // 2026-11-28 1本目を窓に広げたため期待値を変えた
  const kf=dev.sb._hbKeepFrom(), restN=new Set(sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)&&o.date>=kf&&o.date<from).map(o=>o.date)).size;
  ok(at.bf&&at.bf.done===15&&at.bf.total===181&&restN===166,'(2) 受け取り中の印は「済み/全部」＝窓の15日を足した 15/181 日（残りの違う日 166＋窓 15）',{bf:at.bf,restN});
  // 2026-11-28 1本目を窓に広げたため期待値を変えた
  ok(at.band===true&&/（15\/181日）/.test(at.bandMsg),'(2) 受け取り中の帯が出る（15/181日）',at.bandMsg);
  // (3)
  ok(at.lastFull===undefined&&at.markFull===0,'(3) 幕を外した時点では照合済みの印（LAST_FULL）が無い',at);
  ok(dev.log.markFull===1&&!!dev.mem.hbcr_last_full_ts,'(3) 全部終わった後にだけ照合済みの印が付く');
  ok(dev.sb._hbBackfill===null&&dev.band.hidden===true,'終わったら受け取り中の印と帯を片づける');
  ok(dev.sb.hbHistPartial_()===false,'全部そろったら「過去の記録が欠けている」でなくなる（全日の照合済みの印がある）');
  ok(localDiff(dev,srv).length===0,'全部の日がサーバーとそろう');
  ok(dev.log.roster===2,'名簿の同期は幕を外す時に1回と最後に1回（反証レビューで仕様変更）',dev.log.roster);
  // (6)
  ok(at.lockSafe===false,'(6) 裏で受け取っている間は自動ロックで消さない（autoLockSafe が false）');
}

/* ════════ 旧版の GAS（7日刻み）では2本で外れる ════════ */
head('getDaysMax を返さない GAS（7日刻み）');
{
  const srv=makeServer(GAS,makeBoard(120,4),{old7:true});
  const dev=makeDevice(srv);
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true,'追いつきが成功する');
  // 2026-11-28 1本目を窓に広げたため期待値を変えた
  const at7=dev.log.atLift||{days:new Set()}, from7=dev.sb.hbStageFrom_();
  const gd7=srv.calls.filter(c=>c.action==='getDays');
  const winDays=[];for(let k=0;k<=14;k++)winDays.push(ymdLocal(Date.now()-k*DAY));
  ok(!!dev.log.atLift&&winDays[14]===from7&&winDays.every(d=>at7.days.has(d))&&at7.bf.done===15&&at7.bf.total===120,'7日ずつの GAS でも、幕が外れた時点で窓の15日（'+from7+' から今日）がそろい、帯は 15/120 日',at7.bf);
  ok(gd7[0].body.days.length===15&&gd7.slice(1).every(c=>c.body.days.length<=7&&c.body.days.every(d=>d<from7)),'残りは7日ずつ・窓より前の日だけ',gd7.slice(0,3).map(c=>c.body.days.length));
  ok(localDiff(dev,srv).filter(d=>d>=ymdLocal(Date.now()-189*DAY)).length===0,'全部終わると比べる日がそろう');
}

/* ════════ 窓の日数は入居者ごとの上書きの大きい方で決める ════════ */
head('窓の日数（W）');
{
  const dev=makeDevice(makeServer(GAS,makeBoard(2,1)),{residents:[{id:1,name:'入居者甲',room:'101',cfg:{stoolDangerD:10}},{id:2,name:'入居者乙',room:'102'}],cfg:{stoolDangerD:3}});
  ok(dev.sb.hbStageW_()===21,'入居者の上書き（危険10日）がある時は 2×10+1＝21日',dev.sb.hbStageW_());
  dev.sb.D.residents[0].cfg.stoolDangerD=500;
  ok(dev.sb.hbStageW_()===121,'変な値は上限60日で止める（121日）',dev.sb.hbStageW_());
  dev.sb.D.residents=[];dev.sb.D.cfg={};
  ok(dev.sb.hbStageW_()===14,'設定が無い時は14日');
}

/* ════════ 違う日が窓より少ない時は、今までどおり最後まで幕 ════════ */
head('違う日が窓の中だけの時');
{
  const srv=makeServer(GAS,makeBoard(10,4));
  const dev=makeDevice(srv);
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true&&!dev.log.atLift,'幕を先に外さない（照合の完了で今までどおり外れる）',dev.log.ev);
  ok(dev.log.ld[dev.log.ld.length-1]==='hide'&&dev.log.ld.filter(x=>x==='hide').length===1,'幕は最後に1回だけ閉じる');
}

/* ════════ 4. 幕を外した直後に中断 → 次の起動（記録あり・基準あり）で裏の照合が残りを取る ════════ */
head('4. 幕を外した直後に中断し、次の起動で残りを取る');
{
  const sheet=makeBoard(200,6);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv,{failGetDaysAfter:2});   // 今日分・最初の31日は取れ、3本目で通信が切れる
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===false,'途中で切れた追いつきは失敗を返す');
  ok(!!dev.log.atLift,'切れる前に幕は外れている');
  ok(dev.sb._hbBackfill===null&&dev.band.hidden===false&&/一部を受け取れていません/.test(dev.bandMsg.textContent),'失敗で終わったら受け取り中の印は片づけ、帯は「止まっている」文で出し続ける（反証レビューで仕様変更）',dev.bandMsg.textContent);
  ok(!dev.mem.hbcr_last_full_ts&&dev.log.markFull===0,'照合済みの印は付かない（次の起動で照合する）');
  ok(dev.sb.hbHistPartial_()===true&&dev.sb.hbBackfillDeny_()===true,'途中で切れた後も、日数の表示の守りと帳票の止めは残る（反証レビューで仕様変更）');
  ok(dev.sb.autoLockSafe()===true,'途中で切れた後は自動ロックで消せる（今までどおり・止めっぱなしにしない）');
  ok(Number(dev.mem.hbcr_last_sync_ts)>0,'差分の基準はある（次の起動は記録ありの道）');
  ok(dev.log.ld.filter(x=>x==='hide').length===1,'幕を外した後に閉じ直さない',dev.log.ld);
  // 次の起動相当（_initRest の記録・基準のある端末＝差分の後に裏の照合）
  const dev2=makeDevice(srv,{records:dev.sb.D.records.slice(),ls:Object.assign({},dev.mem)});
  ok(dev2.sb._needFullSync()===true&&dev2.sb._getLastSyncTs()>0,'前提: 次の起動は「記録あり・基準あり・照合が要る」');
  const r1=await dev2.sb.syncFromAPI(false,{});
  const v=await dev2.sb.verifyByDigest();
  ok(r1===true&&v===true,'次の起動の差分と裏の照合が成功する');
  ok(localDiff(dev2,srv).length===0,'(4) 残りの日を取り、全部の日がそろう');
  const from=dev2.sb._hbKeepFrom();
  const want=sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)&&o.date>=from).map(o=>o.id).sort();
  const got=dev2.sb.D.records.filter(r=>!/^sys_/.test(String(r.id))).map(r=>String(r.id)).sort();
  ok(JSON.stringify(want)===JSON.stringify(got),'(4) 保持日数の中の記録を1件残らず持つ（'+got.length+'件）');
  ok(dev2.log.markFull===1,'照合済みの印が付く');
}


/* ════════ (a) 途中で切れた端末を読み込み直した後も守りが続き、裏の照合で外れる ════════ */
head('(a) 読み込み直した後の守り（端末に残る状態から決める）');
{
  const sheet=makeBoard(200,6);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv,{failGetDaysAfter:2});
  await dev.sb.syncCatchUp(true,{stage:true});
  // 読み込み直し: メモリの印は全部初期値、localStorage と記録だけ引き継ぐ
  const dev3=makeDevice(srv,{records:dev.sb.D.records.slice(),ls:Object.assign({},dev.mem)});
  ok(dev3.sb._hbHistMark===null&&dev3.sb._hbBackfill===null&&dev3.mem.hbcr_hist_partial==='1','前提: メモリの印は初期値・端末には印（hbcr_hist_partial）が残っている');
  ok(dev3.sb.hbHistPartial_()===true,'(a) 読み込み直した後も「過去の記録がそろっていない」（専用の印から読む）');
  ok(dev3.sb.hbBackfillDeny_()===true,'(a) 帳票の入口は止まる');
  dev3.sb.hbBackfillBand_();
  ok(dev3.band.hidden===false&&/一部を受け取れていません/.test(dev3.bandMsg.textContent),'(a) 帯は「止まっている」文で出る',dev3.bandMsg.textContent);
  const r1=await dev3.sb.syncFromAPI(false,{});
  const vp=dev3.sb.verifyByDigest();
  ok(dev3.sb.hbHistPartial_()===true&&/受け取っています/.test(dev3.bandMsg.textContent)&&!/日）/.test(dev3.bandMsg.textContent),'(a) 裏の照合の間も守りは続き、帯は「受け取っています」（日数なし）',dev3.bandMsg.textContent);
  const v=await vp;
  ok(r1===true&&v===true,'裏の照合が成功する');
  ok(dev3.sb.hbHistPartial_()===false&&dev3.sb.hbBackfillDeny_()===false&&dev3.band.hidden===true&&!('hbcr_hist_partial' in dev3.mem),'(a) 全日の照合が終わると印が消え、帯も消え、帳票が出せる');
  ok(dev3.sb.autoLockSafe()===true,'止まっている間・終わった後の自動ロックは今までどおり');
}

/* ════════ (b) 通常の端末・(e) 接続先の無い端末・連携解除 ════════ */
head('(b)(e) 印の無い端末は LAST_FULL_KEY に関係なく部分にしない');
{
  const srv=makeServer(GAS,makeBoard(2,1));
  const base={hbcr_last_sync_ts:String(Date.now())};
  const d1=makeDevice(srv,{ls:Object.assign({hbcr_last_full_ts:String(Date.now()-3600000)},base)});
  ok(d1.sb.hbHistPartial_()===false,'(b) 照合済みの印あり・専用の印なし＝部分にしない');
  const d2=makeDevice(srv,{ls:Object.assign({hbcr_last_full_ts:String(Date.now()-5*DAY)},base)});
  ok(d2.sb.hbHistPartial_()===false,'(b) 照合済みの印が古くても部分にしない');
  const d4=makeDevice(srv,{ls:base,records:[{id:'r1',residentId:1,date:ymdLocal(Date.now()),type:'urine'}]});
  ok(d4.sb.hbHistPartial_()===false,'(b) 照合済みの印が無くても、専用の印が無ければ部分にしない（記録のある端末）');
  const d3=makeDevice(srv,{ls:{}});d3.sb.apiUrl='';
  d3.sb.hbHistMarkIfEmpty_();
  ok(d3.sb.hbHistPartial_()===false&&!('hbcr_hist_partial' in d3.mem),'(e) 接続先の無い端末は、記録が無くても印を立てない');
}
head('連携解除で印と帯が消える');
{
  const dev=makeDevice(makeServer(GAS,makeBoard(2,1)),{ls:{hbcr_hist_partial:'1'}});
  dev.sb.hbBackfillBand_();
  ok(dev.sb.hbHistPartial_()===true&&dev.band.hidden===false,'前提: 印がある端末は帯が出る');
  dev.sb.hbHistMarkSet_(false);   // 連携解除の処理が呼ぶもの（下で呼び出しの形も確かめる）
  ok(dev.sb.hbHistPartial_()===false&&dev.band.hidden===true&&!('hbcr_hist_partial' in dev.mem),'連携解除で印（メモリ・端末）と帯が消える');
  ok(/apiToken='';clearApiToken\(\);\s*try\{hbHistMarkSet_\(false\)\}catch\(e\)\{\}/.test(SRC),'連携解除（btnApiClear）が印を消す');
}
head('書けない端末');
{
  const dev=makeDevice(makeServer(GAS,makeBoard(2,1)));
  dev.sb.localStorage.setItem=()=>{throw new Error('満杯（試験）')};
  dev.sb.hbHistMarkSet_(true);dev.sb.hbHistMarkLoad_();
  ok(dev.sb.hbHistPartial_()===true,'localStorage に書けない時もメモリの印でその回は守る（読み直しで下ろさない）');
}

/* ════════ 全データ削除の後・IDB_STALE の道・reset の失敗・新しい施設 ════════ */
head('印を立てる場面・立てない場面');
{
  // 全データ削除の後: 記録0・LAST_FULL_KEY と LAST_SYNC が残る
  const sheet=makeBoard(200,4);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv,{ls:{hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  ok(/\n\s*hbHistMarkIfEmpty_\(\);[^\n]*\n\s*var _startupBlock=/.test(SRC),'起動の同期（_initRest）の始まりで印を確かめる');
  ok(/localStorage\.removeItem\('hbcr_v2'\);\s*try\{if\(_hasApiUrlStored\(\)\)hbHistMarkSet_\(true\)\}catch\(e\)\{\}/.test(SRC),'全データ削除（btnClear）は接続先がある時に印を立てる');
  dev.sb.hbHistMarkIfEmpty_();
  ok(dev.sb.hbHistPartial_()===true&&dev.mem.hbcr_hist_partial==='1','全データ削除の後の起動（記録0）で印が立つ');
  dev.sb.fetchTO=async()=>{throw new Error('offline（試験）')};
  const r=await dev.sb.syncFromAPI(false,{});
  ok(r===false&&dev.sb.hbHistPartial_()===true,'途中で切れても守りが残る');
  dev.sb.fetchTO=async(url,o)=>{const s2=srv.post(o.body);return{ok:true,json:async()=>JSON.parse(s2)}};
  const r2=await dev.sb.syncCatchUp(true);
  ok(r2===true&&dev.sb.hbHistPartial_()===false,'「🔄 更新」の全日の照合で印が消える');
}
{
  // IDB_STALE の道（記録あり・基準と LAST_FULL_KEY 無し）では印が立たない
  const sheet=makeBoard(60,4);
  const srv=makeServer(GAS,sheet);
  const recs=sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)).map(o=>Object.assign({},o,{residentId:Number(o.residentId)}));
  const dev=makeDevice(srv,{records:recs,ls:{hbcr_datefix_heal_v1:'1'}});
  let marked=false;const ms=dev.sb.hbHistMarkSet_;dev.sb.hbHistMarkSet_=v=>{if(v)marked=true;ms(v)};
  const r=await dev.sb.syncCatchUp(false);
  ok(r===true&&!marked&&dev.sb.hbHistPartial_()===false,'IDB_STALE の取り直し（記録あり・基準と照合済みの印なし）では印を立てない');
  ok(/if\(!hasLs\)\{\s*_idbForceFullSync\(\);\s*if\(typeof hbHistMarkSet_==='function'&&_hasApiUrlStored\(\)\)hbHistMarkSet_\(true\);/.test(SRC)&&!/function _idbForceFullSync\(\)\{[^}]*hbHistMark/.test(SRC),'印を立てるのは写しが無い道（legacy の !hasLs）だけで、_idbForceFullSync 自体は立てない');
}
{
  // 記録のある端末で reset の追いつきが失敗しても部分にならない（配った接続先の端末）
  const sheet=makeBoard(60,4);
  const srv=makeServer(GAS,sheet);
  const recs=sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)).map(o=>Object.assign({},o,{residentId:Number(o.residentId)}));
  const d40=ymdJst(Date.now()-40*DAY);
  const dev=makeDevice(srv,{records:recs.filter(o=>o.date!==d40),failGetDaysAfter:1,ls:{hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  const r=await dev.sb.syncCatchUp(true,{reset:true,stage:false});
  ok(r===false&&!dev.mem.hbcr_last_full_ts,'前提: reset の追いつきが途中で失敗し、照合済みの印は消えている（今までどおり）');
  ok(dev.sb.hbHistPartial_()===false&&dev.sb.hbBackfillDeny_()===false,'記録のある端末の reset の失敗では部分にしない（帳票が止まらない）');
}
{
  // 新しい施設（サーバーに記録が1件も無い）で初めてつないだ端末
  const srv=makeServer(GAS,[REC_HEADERS_FULL.slice()]);
  const dev=makeDevice(srv);
  let up=false;const ms=dev.sb.hbHistMarkSet_;dev.sb.hbHistMarkSet_=v=>{if(v)up=true;ms(v)};
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true&&up,'新しい施設で初めてつないだ端末: 始まりで印が立つ');
  ok(dev.sb.hbHistPartial_()===false&&dev.band.hidden===true,'照合の成功で印が消え、帯も出ない');
}

/* ════════ 旧 GAS で全件に戻った時も印が付いて外れる ════════ */
head('全件に戻った時（getDays を知らない GAS）');
{
  const sheet=makeBoard(30,4);
  const ctx=makeGasCtx(GAS,sheet,{writable:false,sheets:{Deleted:[['id','deletedAt','date']]},residents:[{id:1,name:'入居者甲',room:'101',active:true}]});
  const srv={calls:[],post(b){const j=JSON.parse(b);if(j.action==='digest'||j.action==='getDays')return JSON.stringify({ok:false,error:'unknown action: '+j.action});this.calls.push(j.action);return ctx.doPost({postData:{contents:b}}).getContent()}};
  const dev=makeDevice(srv,{ls:{hbcr_datefix_heal_v1:'1'}});
  let up=false;const ms=dev.sb.hbHistMarkSet_;dev.sb.hbHistMarkSet_=v=>{if(v)up=true;ms(v)};
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(up,'記録の無い端末は追いつきの始まりで印が立つ');
  ok(r===true&&dev.log.markFull>=1&&dev.sb.hbHistPartial_()===false&&dev.band.hidden===true,'全件で受け取ると照合済みの印が付き、守りと帯が外れる',{r,mf:dev.log.markFull});
}

/* ════════ (c) 受け取り中に入れた記録・消した記録 ════════ */
head('(c) 受け取り中に入れた記録・消した記録は、裏の取り込みの後も残る・戻らない');
{
  const sheet=makeBoard(200,6);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv);
  const old=ymdLocal(Date.now()-60*DAY), yest=ymdJst(Date.now()-DAY);
  let delId=null;
  const rb=dev.sb.renderBoard;
  dev.sb.renderBoard=function(){
    rb();
    if(delId)return;
    // 窓より前の日（まだ受け取っていない60日前）に後から記録を入れる＝送信待ち
    const rec={id:'r_atokara_nyuryoku',residentId:1,date:old,time:'09:00',datetime:old+'T09:00',type:'urine',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
    dev.sb.D.records.push(rec);dev.sb._writeQ.push({action:'addRecord',data:{record:rec}});
    // 受け取り済みの昨日の記録を1件消す＝送信待ちの削除
    const del=dev.sb.D.records.find(r=>String(r.date)===yest&&!/^sys_/.test(String(r.id)));
    delId=String(del.id);
    dev.sb.D.records=dev.sb.D.records.filter(r=>String(r.id)!==delId);dev.sb._writeQ.push({action:'delRecord',data:{id:delId}});
  };
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true&&!!delId,'追いつきが成功する（途中で入力と削除をした）');
  const ids=new Set(dev.sb.D.records.map(x=>String(x.id)));
  ok(ids.has('r_atokara_nyuryoku'),'(c) まだ受け取っていない日に入れた記録は、その日を受け取った後も残る');
  ok(!ids.has(delId),'(c) 消した記録は戻らない');
}

/* ════════ (d) 管理者が配った接続先の道（reset と stage） ════════ */
head('(d) 管理者が配った接続先（reset）でも段階で受け取る');
{
  ok(/syncCatchUp\(true,\{reset:true,stage:_noRec\}\)/.test(SRC)&&/var _noRec=!\(Array\.isArray\(D\.records\)&&D\.records\.some\(function\(r\)\{return isUserRec\(r\)\}\)\);/.test(SRC),
    '(d) _applyDevCfg は記録が1件も無い時だけ stage を渡す（関数が _initRest の中の閉じた関数のため、呼び出しの形を確かめる）');
  const srv=makeServer(GAS,makeBoard(200,4));
  const dev=makeDevice(srv,{ls:{hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  const r=await dev.sb.syncCatchUp(true,{reset:true,stage:true});
  ok(r===true&&!!dev.log.atLift,'(d) 記録の無い端末は reset と一緒でも幕が先に外れる');
  ok(dev.log.atLift&&dev.log.atLift.lastFull===undefined,'(d) reset は前の照合済みの印を消す（今までどおり）');
  ok(srv.calls.some(c=>c.action==='digest')&&localDiff(dev,srv).length===0&&dev.log.markFull===1,'(d) 照合で全日をそろえ、新しい照合済みの印を付ける');
  const srv2=makeServer(GAS,makeBoard(200,4));
  const recs=srv2.ctx?[]:[];
  const dev2=makeDevice(srv2,{records:dev.sb.D.records.slice(),ls:{hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  const r2=await dev2.sb.syncCatchUp(true,{reset:true,stage:false});
  ok(r2===true&&!dev2.log.atLift&&dev2.log.ld.filter(x=>x==='hide').length===1,'(d) 記録のある端末は今までどおり最後まで幕');
}

/* ════════ 終わりの描き直し（_initRest・_applyDevCfg の後処理の実物） ════════ */
head('終わりの描き直し（hbCatchUpDoneRender_）');
{
  const calls=[];const scr={id:'sc-tl'};
  const sb={console:{log(){},warn(){},error(){}},document:{querySelector:()=>scr},
    buildResSel:()=>calls.push('resSel'),renderCfg:()=>calls.push('cfg'),renderBoard:()=>calls.push('board'),renderTL:()=>calls.push('tl'),tlRenderKeepScroll:()=>calls.push('tlKeep')};
  vm.createContext(sb);vm.runInContext([X.fn('hbCatchUpDoneRender_'),X.fn('hbCatchUpFailRender_')].join('\n'),sb);
  sb.hbCatchUpDoneRender_(true);
  ok(JSON.stringify(calls)==='["resSel","cfg","tlKeep"]','先に幕を外した回の時系列は送り位置を保って描き直す',calls);
  calls.length=0;sb.hbCatchUpDoneRender_(false);
  ok(JSON.stringify(calls)==='["resSel","cfg","tl"]','幕を最後まで出した回は今までどおり',calls);
  calls.length=0;scr.id='sc-cfg';sb.hbCatchUpDoneRender_(true);
  ok(JSON.stringify(calls)==='["resSel"]','先に幕を外した回は、設定の画面を書き戻さない（仮置き）',calls);
  calls.length=0;scr.id='sc-board';sb.hbCatchUpFailRender_();
  ok(JSON.stringify(calls)==='["resSel","board"]','途中で切れた時は一覧を描き直す',calls);
  ok(/hbCatchUpDoneRender_\(_lifted0\)/.test(SRC)&&/hbCatchUpDoneRender_\(_lifted1\)/.test(SRC),'起動と配った接続先の後処理がこの関数を使う');
}

/* ════════ 指摘4・5 ════════ */
head('受け取り中の相乗りの知らせ・名簿の同期');
{
  const srv=makeServer(GAS,makeBoard(200,4));
  const dev=makeDevice(srv);
  let toastAt=null,rosterAtLift=null;
  const rb=dev.sb.renderBoard;
  dev.sb.renderBoard=function(){rb();if(toastAt===null){rosterAtLift=dev.log.roster;const p=dev.sb.syncCatchUp(true);toastAt=dev.log.toasts.slice(-1)[0];}};
  await dev.sb.syncCatchUp(true,{stage:true});
  ok(/終わるまでそのままお待ちください/.test(toastAt||''),'受け取り中に「🔄 更新」等を押すと知らせて相乗りする',toastAt);
  ok(dev.log.roster===2,'名簿の同期は幕を外す時に1回・最後に1回',dev.log.roster);
}


/* ════════ 3回目の反証: 印があれば起動・一覧の更新で全日の照合へ進み、印が消える ════════ */
head('印がある端末の起動・一覧の更新');
const tick=async(cond,ms)=>{const t0=Date.now();while(Date.now()-t0<(ms||20000)){if(cond())return true;await new Promise(r=>setTimeout(r,20))}return false};
{
  ok(/var _wantVerify=_needFullSync\(\);\s*if\(!_wantVerify&&hbHistPartial_\(\)\)_wantVerify=true;[^\n]*\n\s*var _byDigest=_wantVerify&&!_startupBlock/.test(SRC),'起動の同期は、印があれば全日の照合が要る扱いにする（_initRest は閉じた関数のため形で確かめ、下で同じ道を通す）');
  // 起動で印あり・記録あり・LAST_FULL が新しい → _byDigest の道（差分 → 裏の照合）
  const sheet=makeBoard(60,4);
  const srv=makeServer(GAS,sheet);
  const recs=sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)).map(o=>Object.assign({},o,{residentId:Number(o.residentId)}));
  const dev=makeDevice(srv,{records:recs,ls:{hbcr_hist_partial:'1',hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  const want=dev.sb._needFullSync()||dev.sb.hbHistPartial_();
  ok(dev.sb._needFullSync()===false&&want===true,'前提: 照合済みの印は新しいが、印があるので照合へ進む');
  const r1=await dev.sb.syncFromAPI(false,{}),v=await dev.sb.verifyByDigest();
  ok(r1===true&&v===true&&dev.sb.hbHistPartial_()===false&&!('hbcr_hist_partial' in dev.mem),'起動の裏の照合が走り、印が消える');
}
{
  // 一覧の「🔄 更新」: 印があれば差分の後に裏の照合を1回・無ければ呼ばない
  const sheet=makeBoard(60,4);
  const srv=makeServer(GAS,sheet);
  const recs=sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)).map(o=>Object.assign({},o,{residentId:Number(o.residentId)}));
  const ls={hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'};
  const dev=makeDevice(srv,{records:recs.slice(),ls:Object.assign({hbcr_hist_partial:'1'},ls)});
  let nv=0;const rv=dev.sb.verifyByDigest;dev.sb.verifyByDigest=function(o){nv++;return rv(o)};
  await dev.sb.refreshView('board');
  const done=await tick(()=>dev.sb.hbHistPartial_()===false);
  ok(nv===1&&done&&dev.log.render.includes('board'),'印がある時の一覧の「🔄 更新」は、差分の後に裏で照合を1回し、印が消えて描き直す',{nv,done});
  const dev2=makeDevice(srv,{records:recs.slice(),ls:Object.assign({},ls)});
  let nv2=0;const rv2=dev2.sb.verifyByDigest;dev2.sb.verifyByDigest=function(o){nv2++;return rv2(o)};
  await dev2.sb.refreshView('tl');await new Promise(r=>setTimeout(r,200));
  ok(nv2===0&&srv.calls.filter(c=>c.action==='digest').length===1,'印が無い時は照合を呼ばない（今までどおり）',{nv2});
  const dev3=makeDevice(srv,{records:recs.slice(),ls:Object.assign({hbcr_hist_partial:'1'},ls)});
  dev3.sb._hbBackfill={done:1,total:2,from:''};
  let nv3=0;const rv3=dev3.sb.verifyByDigest;dev3.sb.verifyByDigest=function(o){nv3++;return rv3(o)};
  await dev3.sb.refreshView('board');
  ok(nv3===0,'受け取りが動いている間は重ねて照合しない');
}
{
  // 利用者の記録が本当に0件の施設: 起動のたびに印を立て直しても、digest 1本で消える
  const srv=makeServer(GAS,[REC_HEADERS_FULL.slice()]);
  let mem={hbcr_last_full_ts:String(Date.now()),hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'};
  for(let k=1;k<=2;k++){
    const dev=makeDevice(srv,{ls:mem});
    dev.sb.hbHistMarkIfEmpty_();   // 起動の同期の始まり（_initRest）と同じ
    ok(dev.sb.hbHistPartial_()===true,'記録0件の施設・'+k+'回目の起動: 印が立つ');
    const d0=srv.calls.filter(c=>c.action==='digest').length;
    const r=await dev.sb.syncCatchUp(true,{stage:true});   // 印ありで記録0件＝段階の受け取りの道
    const nd=srv.calls.filter(c=>c.action==='digest').length-d0;
    ok(r===true&&nd===1&&dev.sb.hbHistPartial_()===false&&dev.band.hidden===true,k+'回目: digest 1本で照合が終わり、印と帯が消える',{nd});
    mem=Object.assign({},dev.mem);
  }
}
head('印の立て方・下ろし方の細部');
{
  ok(/if\(typeof hbHistMarkSet_==='function'&&_hasApiUrlStored\(\)\)hbHistMarkSet_\(true\);/.test(X.fn('_storeLoad')),'(2) 写しが無い道で印を立てるのは、接続先が保存されている時だけ（_storeLoad の中の閉じた関数のため形で確かめる）');
  const dev=makeDevice(makeServer(GAS,makeBoard(2,1)));
  dev.sb.hbHistMarkSet_(true);dev.sb._storeHalt=true;
  dev.sb._markFullSyncReal();
  ok(dev.sb.hbHistPartial_()===true&&dev.mem.hbcr_hist_partial==='1'&&!!dev.mem.hbcr_last_full_ts,'(3) 保存先を消された側のタブ（_storeHalt）は印を下ろさない（照合済みの印の書き込みは今までどおり）');
  dev.sb._storeHalt=false;dev.sb._markFullSyncReal();
  ok(dev.sb.hbHistPartial_()===false,'(3) ふだんは下ろす');
  const d4=makeDevice(makeServer(GAS,makeBoard(2,1)),{ls:{hbcr_hist_partial:'1'}});
  d4.sb.apiUrl='';d4.sb.hbBackfillBand_();
  ok(d4.band.hidden===false&&/^過去の記録を受け取っています。/.test(d4.bandMsg.textContent),'(4) 接続先がまだ届いていない間は「受け取っています」（日数なし）',d4.bandMsg.textContent);
  d4.sb.apiUrl='https://script.google.com/macros/s/kakuu/exec';d4.sb.hbBackfillBand_();
  ok(/一部を受け取れていません/.test(d4.bandMsg.textContent),'(4) 接続先があって止まっている時は「受け取れていません」',d4.bandMsg.textContent);
}

/* ════════ 5. stage を渡さない手動の追いつきは最後まで幕 ════════ */
head('5. 手動の追いつき（stage なし）は最後まで幕');
{
  const srv=makeServer(GAS,makeBoard(200,4));
  const dev=makeDevice(srv);
  const r=await dev.sb.syncCatchUp(true);
  ok(r===true,'追いつきが成功する');
  ok(!dev.log.atLift&&dev.log.render.length===0,'(5) 途中で幕を外さない・描き直さない',dev.log.render);
  ok(dev.log.ld[0].indexOf('show:')===0&&dev.log.ld[dev.log.ld.length-1]==='hide'&&dev.log.ld.filter(x=>x==='hide').length===1,'(5) 幕は最後に1回だけ閉じる',dev.log.ld.slice(-3));
  ok(dev.band.hidden===true&&dev.sb._hbBackfill===null,'帯は出ない');
}

/* ════════ 6. autoLockSafe ════════ */
head('6. 自動ロックの消去の判定');
{
  const dev=makeDevice(makeServer(GAS,makeBoard(2,1)),{ls:{hbcr_last_sync_ts:String(Date.now())}});
  ok(dev.sb.autoLockSafe()===true,'前提: 何も無ければ消してよい');
  dev.sb._hbBackfill={done:31,total:180,from:'2000-01-01'};
  ok(dev.sb.autoLockSafe()===false,'(6) 受け取り中の印がある間は消さない');
  dev.sb._hbBackfill=null;dev.sb._catchUpP=Promise.resolve(true);
  ok(dev.sb.autoLockSafe()===false,'(6) 追いつきの途中は消さない');
  dev.sb._catchUpP=null;
  ok(dev.sb.autoLockSafe()===true,'終われば今までどおり');
}

/* ════════ 7. 受け取り中は深い履歴の数字を出さない ════════ */
head('7. 受け取り中は3か月の平均・帳票・CSV の数字を出さない');
{
  const els={};
  const el=id=>els[id]||(els[id]={id:id,innerHTML:'',textContent:'',value:'',style:{},classList:{add(){},remove(){}},addEventListener(){},querySelector:()=>null,scrollIntoView(){}});
  const log={toasts:[],stats:0,cal:0,csv:0};
  const sb={console:{log(){},warn(){},error(){}},Promise,JSON,Object,Array,String,Number,Math,Date,RegExp,isNaN,Blob:function(){},
    URL:{createObjectURL:()=>'blob:x',revokeObjectURL(){}}};
  vm.createContext(sb);
  vm.runInContext([X.varDecl('_hbBackfill'),X.varDecl('HIST_PARTIAL_KEY'),X.fn('hbHistMarkLoad_'),X.fn('hbHistRunning_'),X.fn('hbHistPartial_'),X.fn('hbBackfillOn_'),X.fn('hbBackfillDeny_'),X.fn('showHist'),X.fn('rpBuildSheet'),X.fn('rpPrint'),X.fn('rpCsv'),X.fn('expCSV'),
    X.fn('fmtEl')].join('\n'),sb);
  Object.assign(sb,{
    $:el,$$:()=>[],D:{residents:[{id:1,name:'入居者甲',room:'101'}],records:[],cfg:{}},
    showToast:m=>{log.toasts.push(m)},hbFieldDeny:()=>false,
    hbDcTag:()=>'',padSetHistHtml:()=>'[おむつ]',stoolCalHtml:()=>{log.cal++;return'[カレンダー]'},laxHistHtml:()=>'[下剤]',guideRateHtml:()=>'[誘導]',padUseHtml:()=>'[枚数]',
    intervalStats:()=>{log.stats++;return{urine:{avgH:5,n:9},stool:{avgH:40,n:3},lax:{avgH:null,n:0},from:'2000-01-01',to:'2000-04-01',gaps:{n:0,days:0}}},
    fmtDur:h=>h==null?'—':h+'時間',fmtMD:d=>d,escapeHtmlText:s=>String(s),recsByRes:()=>[],isUserRec:()=>true,_histRowHtml:()=>'',waterSvg:()=>'',
    _localKeepDays:()=>180,_histAppendChunk:()=>{},openLaxModal:()=>{},STATS_GAP_H:48,STOOL_SMALL_WIN_H:48,STOOL_SMALL_N:3,_histState:null,curHistRid:null,
    RP_VIEW:'monthly',rpMonthly:()=>{log.cal++;return'<div class="rp-pg">帳票</div>'},rpResidents:()=>[]
  });
  sb._hbBackfill={done:31,total:180,from:'2000-01-01'};
  sb.showHist(1);
  ok(log.stats===0&&/受け取り中/.test(el('mHistStats').innerHTML),'(7) 受け取り中は「過去3ヶ月」の平均の数字を出さず「受け取り中」と出す',el('mHistStats').innerHTML);
  ok(log.cal===0&&/受け取っています/.test(el('mHistExtra').innerHTML)&&!/カレンダー\]|下剤\]|誘導\]|枚数\]/.test(el('mHistExtra').innerHTML),'(7) 履歴の排便カレンダー・下剤と反応・誘導・枚数を出さず、注記を出す',el('mHistExtra').innerHTML);
  const t0=log.toasts.length;
  sb.rpBuildSheet();
  ok(log.cal===0&&el('rpSheet').innerHTML===''&&log.toasts.length===t0+1,'(7) 帳票の「画面に出す」は作らずに知らせる',log.toasts.slice(-1));
  sb.rpPrint();sb.rpCsv();sb.expCSV();
  ok(log.toasts.length===t0+4&&log.toasts.slice(t0).every(m=>/過去の記録を受け取っています/.test(m)),'(7) 印刷・帳票の CSV・全件の CSV の入口も止めて知らせる',log.toasts.slice(t0));
  ok(sb.fmtEl(null)==='受け取り中','受け取り中は「未記録」の代わりに「受け取り中」');
  sb._hbBackfill=null;
  sb.showHist(1);
  ok(log.stats===1&&/平均排尿間隔/.test(el('mHistStats').innerHTML),'受け取りが終われば平均の数字を出す（今までどおり）');
  ok(log.cal===1,'終われば排便カレンダーも出す');
  ok(sb.fmtEl(null)==='未記録','終われば「未記録」（今までどおり）');
}

/* ════════ lastR: 窓で切った記録で、最後の排便1回分を軽く見せない（総当たり） ════════ */
head('lastR: 少量の連なりが窓の頭で切れても、軽く見せない（乱数の並び 3000 通り）');
{
  const sb={console:{log(){},warn(){},error(){}},Promise,JSON,Object,Array,String,Number,Math,Date,RegExp,isNaN};
  vm.createContext(sb);
  vm.runInContext([X.varDecl('_hbBackfill'),X.varDecl('HIST_PARTIAL_KEY'),X.fn('hbHistMarkLoad_'),X.fn('hbHistPartial_'),X.varDecl('STOOL_SMALL_N'),X.fn('stoolResetSeries'),X.fn('hbStoolAnchored_'),X.fn('lastR')].join('\n'),sb);
  let seed=12345;const rnd=()=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed/0x7fffffff};
  let lighterNoGuard=0,lighterGuard=0,nullGuard=0,exactGuard=0,cases=0;
  const now=Date.UTC(2026,10,28,3,0,0);
  for(let c=0;c<3000;c++){
    const recs=[];let t=now-40*DAY;
    const pSmall=[0.5,0.8,0.95,1][c%4];
    while(t<now){
      t+=(4+rnd()*(c%3===0?60:30))*3600000;if(t>=now)break;
      const d=new Date(t+9*3600000),ds=d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate());
      const dt=ds+'T'+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())+':00+09:00';
      recs.push({id:'s'+recs.length,residentId:1,type:'stool',date:ds,datetime:dt,stoolAmt:rnd()<pSmall?'少量':'中等量'});
    }
    const cut=now-(10+Math.floor(rnd()*20))*DAY;
    const part=recs.filter(r=>new Date(r.datetime).getTime()>=cut);
    const pick=list=>{sb.recsByRes=()=>list;return sb.lastR(1,'s')};
    sb._hbBackfill=null;
    const full=pick(recs), noGuard=pick(part);
    sb._hbBackfill={done:1,total:2,from:''};
    const guard=pick(part);
    cases++;
    const ts=r=>r?new Date(r.datetime).getTime():-Infinity;
    if(ts(noGuard)>ts(full))lighterNoGuard++;
    if(guard&&ts(guard)>ts(full))lighterGuard++;
    if(!guard)nullGuard++;else if(full&&guard.id===full.id)exactGuard++;
  }
  {const r1=[{id:'a',type:'stool',stoolAmt:'少量',datetime:'2026-11-20T08:00:00+09:00',date:'2026-11-20'},{id:'b',type:'stool',stoolAmt:'少量',datetime:'2026-11-21T08:00:00+09:00',date:'2026-11-21'},{id:'c',type:'stool',stoolAmt:'少量',datetime:'2026-11-22T08:00:00+09:00',date:'2026-11-22'}];
    const lsm={hbcr_hist_partial:'1'};sb.localStorage={getItem:k=>k in lsm?lsm[k]:null};
    sb.recsByRes=()=>r1;sb._hbBackfill=null;sb._hbHistMark=null;
    ok(sb.lastR(1,'s')===null,'(a) 専用の印がある端末（読み込み直した後を含む）は、少量だけの並びを受け取り中にする');
    delete lsm.hbcr_hist_partial;sb._hbHistMark=null;
    ok(sb.lastR(1,'s')&&sb.lastR(1,'s').id==='c','(b) 印が無ければ今までどおり（3回目で1回分）');}
  console.log('  （守りなしで軽く出た並び '+lighterNoGuard+' / 守りありで軽く出た並び '+lighterGuard+' / 受け取り中にした並び '+nullGuard+' / 一致した並び '+exactGuard+' / 全 '+cases+'）');
  ok(lighterNoGuard>0,'前提: 窓で切るだけだと、最後の1回分が実際より新しく出る並びがある（守りが要る）',lighterNoGuard);
  ok(lighterGuard===0,'受け取り中の守りがあると、最後の1回分が実際より新しく出る並びは0（軽く見せない）',lighterGuard);
  ok(exactGuard+nullGuard===cases,'守りありの答えは「全部の記録の時と同じ」か「受け取り中（null）」のどちらか',{exactGuard,nullGuard,cases});
  ok(exactGuard>cases*0.5,'ふつうの並び（少量だけが続かない）では、ほとんどそのまま出せる（'+exactGuard+'/'+cases+'）');
  sb._hbBackfill=null;
}

/* ════════ 9. 記録の無い端末の起動: digest を先に始め、1本目で窓を受け取る（2026-11-28） ════════ */
const reqs=ev=>ev.filter(e=>/^req:/.test(e));
const liftIdx=dev=>dev.log.ev.indexOf('render');
const sheetIds=(sheet,from)=>sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(String(o.id))&&String(o.date)>=from).map(o=>String(o.id)).sort();
const devIds=dev=>dev.sb.D.records.filter(r=>!/^sys_/.test(String(r.id))).map(r=>String(r.id)).sort();
function addRow(sheet,id,daysAgo){
  const t=Date.now()-daysAgo*DAY, ds=ymdJst(t);
  const row={id:id,residentId:1,date:ds,time:'11:00',datetime:ds+'T11:00',type:'urine',urineAmt:'中',consistency:'',notes:'',staff:'職員甲',
    createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  sheet.push(REC_HEADERS_FULL.map(h=>row[h]===undefined?'':row[h]));
}
function delRow(sheet,delSheet,daysAgo){
  const ds=ymdJst(Date.now()-daysAgo*DAY);
  const k=sheet.findIndex((r,i)=>i>0&&rowObj(r).date===ds&&!/^sys_/.test(String(rowObj(r).id)));
  const id=String(rowObj(sheet[k]).id);sheet.splice(k,1);delSheet.push([id,Date.now(),ds]);return id;
}
head('9. 記録の無い端末の起動: 幕が外れるまでの通信は窓の getDays と digest の2本（同時に出す）');
{
  const sheet=makeBoard(200,6);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv,{net:{delay:b=>b.action==='digest'?30:10}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true,'追いつきが成功する',dev.log.toasts);
  const ev=dev.log.ev, iR=liftIdx(dev), iH=ev.lastIndexOf('hide',iR);
  const pre=reqs(ev.slice(0,iH));
  ok(iR>0&&iH>=0,'幕が先に外れる',ev.slice(0,12));
  ok(pre.length===2&&pre.indexOf('req:digest')>=0&&pre.indexOf('req:getDays:15')>=0,'幕が外れるまでに出た要求は「窓（15日）の getDays」と digest の2本だけ',pre);
  ok(ev.indexOf('req:digest')<ev.indexOf('res:getDays:15')&&ev.indexOf('req:getDays:15')<ev.indexOf('res:digest'),'2本は同時に出ている（digest の要求は窓の答えより前・窓の要求は digest の答えより前）',ev.slice(0,6));
  const w=srv.calls.find(c=>c.action==='getDays');
  ok(w&&w.body.sys===true&&w.body.days[0]===ymdLocal(Date.now())&&w.body.days.every((d,i)=>i===0||w.body.days[i-1]>d),'窓の getDays は今日から新しい順・職員の一覧の控えつき',w&&w.body);
  const post=reqs(ev.slice(iR));
  ok(post.length>=1&&post.every(e=>/^req:getDays:/.test(e)),'3本目以降（残りの日）は幕の後',post.slice(0,3));
  ok(srv.calls.filter(c=>c.action==='digest').length===1,'digest は1本だけ（先に始めた分を照合で使う）');
  const from=dev.sb.hbStageFrom_(), at=dev.log.atLift||{days:new Set()};
  const want=new Set(sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)&&o.date>=from).map(o=>o.date));
  ok([...want].every(d=>at.days.has(d)),'幕を外した時点で、窓の日（'+from+' から今日）が全部手元にある',[...want].filter(d=>!at.days.has(d)));
  ok(at.lastFull===undefined&&at.markFull===0&&at.lockSafe===false&&at.band===true,'幕を外した時点では照合済みの印が無く、自動ロックで消さず、帯が出ている',at);
  ok(Number(dev.mem.hbcr_last_sync_ts)>0,'差分の基準は digest の読み始めから作られている');
  ok(dev.log.markFull===1&&!('hbcr_hist_partial' in dev.mem)&&dev.sb.hbHistPartial_()===false&&dev.band.hidden===true&&dev.sb._hbBackfill===null,'最後に照合済みの印が付き、印と帯が消える');
  ok(localDiff(dev,srv).length===0,'全部の日がサーバーとそろう');
  ok(dev.log.toasts.length===0,'知らせは出ない',dev.log.toasts);
}
/* 配った接続先（_applyDevCfg の reset＋stage）で記録の無い端末も同じ道に入る（反証 2026-11-28 の指摘で足した） */
head('9. 配った接続先（reset＋stage）・記録の無い端末');
{
  const sheet=makeBoard(60,3);
  const srv=makeServer(GAS,sheet);
  const OLD=String(Date.now()-40*DAY);
  const dev=makeDevice(srv,{ls:{hbcr_last_sync_ts:OLD,hbcr_last_full_ts:OLD},net:{delay:b=>b.action==='digest'?30:10}});
  const r=await dev.sb.syncCatchUp(true,{reset:true,stage:true});
  ok(r===true,'追いつきが成功する',dev.log.toasts);
  const ev=dev.log.ev, iR=liftIdx(dev), iH=ev.lastIndexOf('hide',iR);
  const pre=reqs(ev.slice(0,iH));
  ok(iR>0&&pre.length===2&&pre.indexOf('req:digest')>=0&&pre.some(e=>/^req:getDays:/.test(e)),'幕が外れるまでの要求は窓の getDays と digest の2本',pre);
  ok(dev.mem.hbcr_last_sync_ts!==OLD&&Number(dev.mem.hbcr_last_sync_ts)>Number(OLD),'前の接続先の基準は使わず、新しい接続先の digest から基準を作り直す',dev.mem.hbcr_last_sync_ts);
  ok(dev.log.markFull===1&&dev.sb.hbHistPartial_()===false&&localDiff(dev,srv).length===0,'最後に全部の日がそろい、照合済みの印が付く');
}
for(const order of ['digest が先に読む','窓が先に読む']){
  head('9. 窓と digest の読みの間にサーバーで追加・削除（'+order+'）');
  const sheet=makeBoard(200,6), delSheet=[['id','deletedAt','date']];
  const srv=makeServer(GAS,sheet,{delSheet});
  let reads=0, delIn=null, delOut=null;
  const before=b=>{
    if(b.action==='digest'||(b.action==='getDays'&&b.days.length>1&&reads<2)){
      reads++;
      if(reads===2){addRow(sheet,'r_naka_tsuika',3);addRow(sheet,'r_soto_tsuika',60);delIn=delRow(sheet,delSheet,2);delOut=delRow(sheet,delSheet,50)}
    }
  };
  const dFirst=order==='digest が先に読む';
  const dev=makeDevice(srv,{net:{delay:b=>b.action==='digest'?(dFirst?5:30):(dFirst?30:5),before}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true&&reads===2,'追いつきが成功する（間に変更を入れた）',{r,reads});
  const ev=dev.log.ev;
  ok(dFirst?ev.indexOf('res:digest')<ev.indexOf('res:getDays:15'):ev.indexOf('res:getDays:15')<ev.indexOf('res:digest'),'前提: 読む順が '+order,ev.slice(0,6));
  const from=dev.sb._hbKeepFrom(), ids=new Set(devIds(dev));
  ok(ids.has('r_naka_tsuika')&&ids.has('r_soto_tsuika'),'間に足された記録（窓の中・窓の外）を取りこぼさない');
  ok(!ids.has(delIn)&&!ids.has(delOut),'間に消された記録（窓の中・窓の外）が手元に戻らない',{delIn,delOut});
  ok(JSON.stringify(devIds(dev))===JSON.stringify(sheetIds(sheet,from)),'手元の記録がサーバーと1件残らず一致する');
  ok(localDiff(dev,srv).length===0&&dev.log.markFull===1,'全部の日がそろい、照合済みの印が付く');
}
head('9. 届いた設定で窓が広がる時（危険の日数を大きく）');
for(const c of [{srvD:10,locD:3,first:15,W:21},{srvD:20,locD:20,first:31,W:41}]){
  const sheet=makeBoard(200,4);
  const srv=makeServer(GAS,sheet,{config:{stoolDangerD:c.srvD}});
  const dev=makeDevice(srv,{cfg:{stoolDangerD:c.locD},net:{delay:()=>5}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  const w=srv.calls.find(x=>x.action==='getDays');
  ok(r===true&&w.body.days.length===c.first,'1本目の窓は手元の設定で '+c.first+' 日（31日まで）',w.body.days.length);
  ok(dev.sb.hbStageW_()===c.W,'届いた設定で窓は '+c.W+' 日になる',dev.sb.hbStageW_());
  const from=dev.sb.hbStageFrom_(), at=dev.log.atLift||{days:new Set()};
  const want=new Set(sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)&&o.date>=from).map(o=>o.date));
  ok(!!dev.log.atLift&&[...want].every(d=>at.days.has(d)),'幕は早く外れない（外れた時点で広がった窓の '+want.size+' 日が全部手元にある）',[...want].filter(d=>!at.days.has(d)));
  ok(localDiff(dev,srv).length===0&&dev.log.markFull===1,'最後に全部の日がそろう');
}
head('9. 届いた設定で保持日数が延びる時（先に始めた digest の始まりの日より前の日がある）');
{
  const sheet=makeBoard(300,2);
  const srv=makeServer(GAS,sheet,{config:{localKeepDays:270}});
  const dev=makeDevice(srv,{keepFromCfg:true,net:{delay:()=>5}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  const dg=srv.calls.filter(c=>c.action==='digest');
  ok(r===true&&dev.sb._localKeepDays()===270,'前提: 1本目で届いた設定で保持日数が 180→270 日になる',dev.sb._localKeepDays());
  ok(dg.length===2&&dg[0].body.from>dg[1].body.from,'先に始めた digest（180日）は使わず、270日の始まりで取り直す',dg.map(c=>c.body.from));
  ok(JSON.stringify(devIds(dev))===JSON.stringify(sheetIds(sheet,dev.sb._hbKeepFrom()))&&dev.log.markFull===1,'270日ぶんを1件残らず受け取ってから照合済みの印を付ける');
}
head('9. 旧 GAS への戻り道');
{
  // GETDAYS_MAX が 7 の GAS（1回7日まで）
  const src7=GAS.replace('const GETDAYS_MAX = 31;','const GETDAYS_MAX = 7;');
  ok(src7!==GAS,'前提: GAS の GETDAYS_MAX を 7 に置き換えられた');
  const sheet=makeBoard(120,4);
  const srv=makeServer(src7,sheet);
  const dev=makeDevice(srv,{net:{delay:()=>5}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  const gd=srv.calls.filter(c=>c.action==='getDays');
  ok(r===true,'1回7日までの GAS でも起動が成功する',dev.log.toasts);
  ok(gd[0].body.days.length===15&&gd[1].body.days.length===1&&gd[1].body.sys===true&&gd.slice(2).every(c=>c.body.days.length<=7),'窓（15日）を断られたら今日1日＋控えでやり直し、残りは7日ずつ',gd.slice(0,4).map(c=>c.body.days.length));
  ok(dev.log.toasts.length===0,'断られた1本目で失敗の知らせを出さない',dev.log.toasts);
  const from=dev.sb.hbStageFrom_(), at=dev.log.atLift||{days:new Set()};
  const want=new Set(sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)&&o.date>=from).map(o=>o.date));
  ok(!!dev.log.atLift&&[...want].every(d=>at.days.has(d)),'幕が外れた時点で窓の日が全部手元にある');
  ok(localDiff(dev,srv).length===0&&dev.log.markFull===1&&dev.sb.hbHistPartial_()===false,'全部そろって印が消える');
}
{
  // digest を知らない GAS
  const sheet=makeBoard(60,4);
  const base=makeServer(GAS,sheet);
  const srv={ctx:base.ctx,calls:base.calls,post(b){const j=JSON.parse(b);if(j.action==='digest'){base.calls.push({action:'digest',body:j});return JSON.stringify({ok:false,error:'unknown action: digest'})}return base.post(b)}};
  const dev=makeDevice(srv,{net:{delay:()=>5},ls:{hbcr_datefix_heal_v1:'1'}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true&&srv.calls.some(c=>c.full),'digest を知らない GAS は今までどおり全件へ戻って成功する',srv.calls.map(c=>c.action));
  ok(dev.log.markFull>=1&&dev.sb.hbHistPartial_()===false&&JSON.stringify(devIds(dev))===JSON.stringify(sheetIds(sheet,dev.sb._hbKeepFrom())),'全件で受け取り、印が消え、手元がサーバーと一致する');
}
{
  // sys を知らない GAS（sysVer を返さない版）
  const srcNoSys=GAS.replace('sysVer: wantSys ? 1 : undefined','sysVer: undefined');
  ok(srcNoSys!==GAS,'前提: GAS の sysVer を返さない版を作れた');
  const sheet=makeBoard(60,4);
  const srv=makeServer(srcNoSys,sheet);
  const dev=makeDevice(srv,{net:{delay:()=>5}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  ok(r===true&&srv.calls.some(c=>c.full)&&dev.log.markFull>=1&&dev.sb.hbHistPartial_()===false,'sys を知らない GAS は今までどおり全件へ戻って成功する',srv.calls.map(c=>c.action));
  await new Promise(r=>setTimeout(r,50));
  ok(unhandled===0,'先に始めた digest を使わずに抜けても、未処理の拒否が出ない',unhandled);
}
head('9. digest の通信が失敗した時');
{
  const sheet=makeBoard(200,4);
  const srv=makeServer(GAS,sheet);
  const dev=makeDevice(srv,{net:{delay:()=>5,fail:b=>b.action==='digest'}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  await new Promise(r=>setTimeout(r,50));
  ok(r===false,'追いつきは失敗を返す');
  ok(dev.log.ld[dev.log.ld.length-1]==='hide'&&dev.sb._catchUpLoaderOn===false&&!dev.log.atLift,'幕は閉じる（先に外さない）',dev.log.ld);
  ok(dev.sb.hbHistPartial_()===true&&dev.mem.hbcr_hist_partial==='1'&&dev.log.markFull===0&&!dev.mem.hbcr_last_full_ts,'印は残り、照合済みにしない');
  ok(!srv.calls.some(c=>c.full),'通信の失敗では全件に戻さない（今までどおり）');
  ok(unhandled===0,'未処理の Promise 拒否が出ない',unhandled);
}
{
  // 窓の getDays と digest の両方が通信の失敗（先に始めた digest を待たずに抜ける道）
  const srv=makeServer(GAS,makeBoard(30,4));
  const dev=makeDevice(srv,{net:{delay:b=>b.action==='digest'?30:5,fail:()=>true}});
  const r=await dev.sb.syncCatchUp(true,{stage:true});
  await new Promise(r=>setTimeout(r,80));
  ok(r===false&&dev.log.ld[dev.log.ld.length-1]==='hide'&&dev.sb.hbHistPartial_()===true,'両方切れても幕は閉じ、印は残る');
  ok(dev.log.toasts.length===1&&/API同期失敗/.test(dev.log.toasts[0]),'1本目の通信の失敗は今までと同じ知らせを1回出す',dev.log.toasts);
  ok(unhandled===0,'未処理の Promise 拒否が出ない',unhandled);
}
head('9. 記録のある端末・基準のある端末の通信の順序は今までどおり');
{
  const sheet=makeBoard(60,4);
  const recs=sheet.slice(1).map(rowObj).filter(o=>!/^sys_/.test(o.id)).map(o=>Object.assign({},o,{residentId:Number(o.residentId)}));
  // 記録あり・基準なし（stage を渡しても）
  const s1=makeServer(GAS,sheet);
  const d1=makeDevice(s1,{records:recs.slice(),net:{delay:()=>5},ls:{hbcr_datefix_heal_v1:'1'}});
  const r1=await d1.sb.syncCatchUp(true,{stage:true});
  const e1=d1.log.ev.filter(e=>/^(req|res):/.test(e));
  ok(r1===true&&JSON.stringify(e1.slice(0,4))===JSON.stringify(['req:getDays:1','res:getDays:1','req:digest','res:digest'])&&s1.calls[0].body.sys===true,'記録のある端末: 今日1日＋控え → 答えの後に digest（今までどおり）',e1.slice(0,4));
  // 記録なし・基準あり（全データ削除の後）
  const s2=makeServer(GAS,sheet);
  const d2=makeDevice(s2,{net:{delay:()=>5},ls:{hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  const r2=await d2.sb.syncCatchUp(true,{stage:true});
  const e2=d2.log.ev.filter(e=>/^(req|res):/.test(e));
  ok(r2===true&&JSON.stringify(e2.slice(0,6))===JSON.stringify(['req:getDays:1','res:getDays:1','req:getAll','res:getAll','req:digest','res:digest'])&&s2.calls[1].body.since>0,'基準のある端末: 今日1日 → 差分（窓つき） → digest（今までどおり）',e2.slice(0,6));
  // 手動の更新（stage なし・記録なし）
  const s3=makeServer(GAS,sheet);
  const d3=makeDevice(s3,{net:{delay:()=>5}});
  const r3=await d3.sb.syncCatchUp(true);
  const e3=d3.log.ev.filter(e=>/^(req|res):/.test(e));
  ok(r3===true&&JSON.stringify(e3.slice(0,4))===JSON.stringify(['req:getDays:1','res:getDays:1','req:digest','res:digest'])&&!d3.log.atLift,'手動の更新（stage なし）: 今日1日 → digest・最後まで幕（今までどおり）',e3.slice(0,4));
  // reset（記録なしでも stage なし）
  const s4=makeServer(GAS,sheet);
  const d4=makeDevice(s4,{net:{delay:()=>5},ls:{hbcr_last_sync_ts:String(Date.now()-60000),hbcr_datefix_heal_v1:'1'}});
  const r4=await d4.sb.syncCatchUp(true,{reset:true});
  const e4=d4.log.ev.filter(e=>/^(req|res):/.test(e));
  ok(r4===true&&JSON.stringify(e4.slice(0,4))===JSON.stringify(['req:getDays:1','res:getDays:1','req:digest','res:digest']),'接続先の保存（reset・stage なし）: 今日1日 → digest（今までどおり）',e4.slice(0,4));
}

/* ════════ 8. IndexedDB を開く待ち ════════ */
head('8. IndexedDB を開く待ち（移し替え済みの端末＝手元の localStorage に写しが無く、諦めると全部の取り直しになる時だけ長く）');
{
  const mem={};
  const sb={console:{log(){},warn(){},error(){}},localStorage:{getItem(k){return k in mem?mem[k]:null},setItem(k,v){mem[k]=String(v)},removeItem(k){delete mem[k]}}};
  vm.createContext(sb);
  vm.runInContext([X.varDecl('IDB_MIGRATED_KEY'),X.varDecl('IDB_OPEN_TIMEOUT_MS'),X.varDecl('IDB_OPEN_TIMEOUT_LONG_MS'),X.fn('_idbWaitMs')].join('\n'),sb);
  const w=()=>JSON.stringify(sb._idbWaitMs());
  ok(w()===JSON.stringify({open:3000,read:8000}),'移し替え前は今までどおり 3秒/8秒',w());
  mem.hbcr_idb_migrated='1';
  ok(w()===JSON.stringify({open:15000,read:20000}),'(8) 移し替え済みで写し（hbcr_v2）が無い時だけ 15秒/20秒',w());
  mem.hbcr_v2='{}';
  ok(w()===JSON.stringify({open:3000,read:8000}),'移し替え済みでも写しがある時は 3秒/8秒',w());
  delete mem.hbcr_idb_migrated;
  ok(w()===JSON.stringify({open:3000,read:8000}),'写しだけある時も 3秒/8秒');
  ok(/return _idbOpen\(_w\.open\)\.then/.test(X.fn('_storeLoad'))&&/_idbReadAll\(db,_w\.read\)/.test(X.fn('_storeLoad')),'起動の読み込み（_storeLoad）がこの待ちを使う');
}

await new Promise(r=>setTimeout(r,100));
ok(unhandled===0,'試験の全体を通して、未処理の Promise 拒否が出ない',unhandled);

console.log('\n══════════════════════════════════');
console.log('  ✅ '+pass+' 件  /  ❌ '+fail+' 件');
console.log('══════════════════════════════════');
process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1)});
