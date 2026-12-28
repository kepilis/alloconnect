(function(scope){
'use strict';
const ID=/^[A-Za-z0-9_-]{43}$/,SID=/^[a-f0-9]{32}$/,MAX=100;
const clean=s=>String(s||'').replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,24);
const clone=x=>JSON.parse(JSON.stringify(x));
const stable=x=>JSON.stringify(x===undefined?null:x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const compareId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
function check(v,message){if(!v)throw Error(message)}
function avatar(a){if(a==null)return null;check(/^image\/(png|jpeg|webp|gif)$/.test(a.mime)&&typeof a.b64==='string'&&a.b64.length>0&&a.b64.length%4===0&&/^[A-Za-z0-9+/]*={0,2}$/.test(a.b64)&&a.b64.length/4*3-(a.b64.endsWith('==')?2:a.b64.endsWith('=')?1:0)<=1048576,'Аватар должен быть PNG/JPEG/WebP/GIF до 1 МБ');return {mime:a.mime,b64:a.b64}}

function addresses(xs){return (Array.isArray(xs)?xs:[]).filter(a=>a&&['lan','tailscale','stun','upnp','public'].includes(a.kind)&&/^\d+\.\d+\.\d+\.\d+$/.test(a.ip)&&a.ip.split('.').every(n=>+n<=255)&&Number.isInteger(a.port)&&a.port>0&&a.port<=65535).slice(0,8).map(a=>({kind:a.kind,ip:a.ip,port:a.port}))}
function snapshot(s){check(s&&ID.test(s.device?.id),'Не получен идентификатор устройства');check(Array.isArray(s.friends)&&s.friends.length<=MAX,'В прототипе поддерживается до 100 друзей');
 const summary=s.dataSummary||{messages:0,rows:0,bytes:0};for(const k of ['messages','rows','bytes'])check(Number.isSafeInteger(summary[k])&&summary[k]>=0&&summary[k]<=128*1024*1024,'Некорректный объём данных');check(!s.device.kind||['desktop','phone'].includes(s.device.kind),'Неизвестный тип устройства');const seen=new Set();const friends=s.friends.map(f=>{check(f&&ID.test(f.id)&&!seen.has(f.id),'Некорректный или повторный контакт');seen.add(f.id);return {id:f.id,nick:clean(f.nick)||'Друг',addrs:addresses(f.addrs),renamed:!!f.renamed}}).sort(compareId);
 return {dataSummary:summary,device:{id:s.device.id,...(s.device.kind?{kind:s.device.kind}:{}),name:clean(s.device.name)||'Устройство'},profile:{nick:clean(s.profile?.nick)||'Без имени',avatar:avatar(s.profile?.avatar)},friends,accountId:s.accountId||null};
}
function conflicts(a,b){const peer=new Map(b.friends.map(f=>[f.id,f]));return {profile:JSON.stringify(a.profile)!==JSON.stringify(b.profile),contacts:a.friends.filter(f=>peer.has(f.id)&&peer.get(f.id).nick!==f.nick).map(f=>({id:f.id,host:f.nick,peer:peer.get(f.id).nick}))}}
function proposal(a,b,choices,id,sid){
 a=snapshot(a);b=snapshot(b);check(SID.test(id)&&SID.test(sid),'Некорректная операция');check(!a.accountId||a.accountId===id,'Нельзя заменить существующий аккаунт ПК');check(!b.accountId||b.accountId===id,'Объединение двух уже связанных аккаунтов пока не поддерживается');
 const c=conflicts(a,b);check(!c.profile||['host','peer'].includes(choices.profile),'Выберите данные профиля');
 const selfIds=new Set([a.device.id,b.device.id]);const map=new Map(a.friends.filter(f=>!selfIds.has(f.id)).map(f=>[f.id,clone(f)]));
 for(const f of b.friends){if(selfIds.has(f.id))continue;const old=map.get(f.id);if(!old){map.set(f.id,clone(f));continue}if(old.nick!==f.nick){check(['host','peer'].includes(choices.contacts?.[f.id]),'Выберите подпись контакта');old.renamed=true;if(choices.contacts[f.id]==='peer')old.nick=f.nick}else old.renamed=old.renamed||f.renamed;old.addrs=addresses([...old.addrs,...f.addrs].filter((v,i,all)=>all.findIndex(x=>x.ip===v.ip&&x.port===v.port)===i))}
 const account={v:1,id,operation:sid,profile:clone(choices.profile==='peer'?b.profile:a.profile),friends:[...map.values()].sort(compareId),devices:[a.device,b.device]};
 check(map.size<=MAX,'В общем списке может быть до 100 друзей');check((a.dataSummary.rows+b.dataSummary.rows)<=65536,'Слишком много записей истории для объединения');check(a.dataSummary.bytes+b.dataSummary.bytes+new TextEncoder().encode(JSON.stringify(account)).length<16*1024*1024,'Слишком большой объём истории для объединения; исходные данные не изменены');check(new TextEncoder().encode(JSON.stringify(account)).length<3*1024*1024,'Слишком большой профиль');return account;
}
class Engine{
 constructor(adapter){this.a=adapter;this.s=null;this.account=null;this.error='';this.busy=false;this.serial=Promise.resolve();this.receipt=null;this.ticking=false;this.initialized=false;this.chunkBuffers=new Map()}
 emit(){this.a.changed?.(this)}
 async init(){const saved=await this.a.read();this.account=saved.account||null;this.receipt=saved.receipt||null;this.syncState=saved.sync||null;this.syncRecovery=saved.syncRecovery||null;this.initialized=true;
  if(saved.recovery){this.s={...saved.recovery,prepared:true,localVerified:true,remoteVerified:true,localApproved:true,remoteApproved:true};await this.apply();}this.emit();return this}
 async save(recovery=null){await this.a.write({v:1,account:this.account,recovery,receipt:this.receipt,sync:this.syncState||null,syncRecovery:this.syncRecovery||null})}
 fail(e){this.error=e?.message||String(e);this.emit()}
 async run(fn){try{this.error='';return await fn()}catch(e){this.fail(e);throw e}}
 async create(){return this.run(async()=>{check(this.initialized,'Данные ещё не загружены или повреждены');check(!this.s,'Сначала завершите текущую привязку');const info=await this.a.info();check(ID.test(info.id),'Канал друзей ещё запускается');check(!this.account||this.account.devices.length===1,'Можно связать два устройства');const originalFriends=(await this.a.snapshot(info)).friends.map(f=>f.id);const inv=await this.a.invite();check(inv?.code?.startsWith('ALOF.'),'Не удалось создать приглашение');
  this.s={role:'host',originalFriends,sid:this.a.random(),exp:this.a.now()+300000,phase:'invite',peer:null,invitation:inv.code,localVerified:false,remoteVerified:false};this.s.code='ALOP1.'+this.a.encode({v:2,feature:'alloconnect-account-1',sid:this.s.sid,exp:this.s.exp,code:inv.code});this.emit();return this.s.code})}
 async join(code){return this.run(async()=>{check(this.initialized,'Данные ещё не загружены или повреждены');check(!this.s,'Сначала завершите текущую привязку');const raw=String(code||'').replace(/\s/g,'');check(raw.startsWith('ALOP1.')&&raw.length<3000,'Неверный код подключения');const c=this.a.decode(raw.slice(6));check(c.v===2&&c.feature==='alloconnect-account-1','Обновите оба приложения до версии с общим аккаунтом и создайте новый код');check(SID.test(c.sid)&&c.exp>this.a.now()&&c.exp<=this.a.now()+310000&&typeof c.code==='string','Код истёк или повреждён');const parsed=await this.a.parse(c.code);check(parsed.ok&&!parsed.own&&ID.test(parsed.id),'Неверное устройство');check(!this.account,'Это устройство уже связано с аккаунтом');
  this.s={role:'peer',sid:c.sid,exp:c.exp,phase:'linking',peer:parsed.id,nonce:this.a.random(),localVerified:false,remoteVerified:false,wasFriend:!!parsed.already};const r=await this.a.use(c.code);check(r.ok,'Не удалось использовать код');this.emit()})}
 async acceptDevice(id){return this.run(async()=>{check(this.s?.role==='host'&&this.s.phase==='invite'&&ID.test(id),'Нет ожидаемой привязки');this.s.wasFriend=!!this.s.originalFriends?.includes(id);const ok=await this.a.accept(id);check(ok,'Запрос уже недоступен');this.s.peer=id;this.s.phase='linking';this.emit()})}
 async send(kind,data={}){const s=this.s;if(!s?.peer)return;const message={t:'account-prototype-v1',sid:s.sid,kind,...data},encoded=this.a.encode(message);const send=async msg=>{const r=await this.a.send(s.peer,msg);check(r!==false&&r?.ok!==false,'Устройство недоступно. Повторим после восстановления связи')};if(encoded.length<=24000){await send(message);return}check(['snapshot','proposal'].includes(kind)&&encoded.length<=4*1024*1024,'Слишком большой объём данных привязки');const batch=this.a.random(),hash=await this.a.hash(stable(message)),n=Math.ceil(encoded.length/24000);for(let i=0;i<n;i++)await send({t:'account-prototype-v1',sid:s.sid,kind:'chunk',batch,hash,n,i,data:encoded.slice(i*24000,(i+1)*24000)})}

 async startVerification(nonce){const info=await this.a.info();const s=this.s;s.nonce=nonce;const host=s.role==='host'?info.id:s.peer,peer=s.role==='peer'?info.id:s.peer;s.phrase=(await this.a.hash(s.sid+'|'+host+'|'+peer+'|'+nonce)).slice(0,16).match(/.{4}/g).join(' · ');s.phase='verify';this.emit()}
 async verify(){return this.run(async()=>{check(this.s?.phase==='verify','Сначала сравните проверочные коды');this.s.localVerified=true;await this.send('verified',{nonce:this.s.nonce});await this.exchange();this.emit()})}
 async exchange(){const s=this.s;if(!s?.localVerified||!s.remoteVerified)return;if(!s.local){const info=await this.a.info();s.local=snapshot(await this.a.snapshot(info));s.local.friends=s.local.friends.filter(f=>![info.id,s.peer].includes(f.id));}
  if(s.phase==='verify')s.phase='exchange';await this.send('snapshot',{snapshot:s.local});this.emit()}
 getConflicts(){const s=this.s;return s?.local&&s.remote?conflicts(s.role==='host'?s.local:s.remote,s.role==='host'?s.remote:s.local):null}
 async propose(choices){return this.run(async()=>{const s=this.s;check(s?.role==='host'&&s.local&&s.remote,'Ждём данные второго устройства');check(!s.localApproved&&!s.remoteApproved,'Подтверждённое предложение менять нельзя');s.choices=clone(choices);s.proposal=proposal(s.local,s.remote,choices,this.account?.id||this.a.random(),s.sid);s.digest=await this.a.hash(stable(s.proposal));s.phase='review';await this.send('proposal',{choices:s.choices,account:s.proposal,digest:s.digest});this.emit()})}
 async approve(){return this.run(async()=>{const s=this.s;check(s?.phase==='review'&&s.proposal,'Сначала проверьте результат');s.localApproved=true;await this.send('approved',{digest:s.digest});await this.commitIfReady();this.emit()})}
 recovery(){const s=this.s;return {role:s.role,sid:s.sid,peer:s.peer,proposal:s.proposal,digest:s.digest,phase:s.phase}}
 async commitIfReady(){const s=this.s;if(s?.role!=='host'||!s.localApproved||!s.remoteApproved)return;s.phase='committing';await this.a.backup?.(s.sid);await this.save(this.recovery());s.prepared=true;await this.apply();await this.send('commit',{digest:s.digest});this.emit()}
 async apply(){const s=this.s;check(s?.proposal&&s.prepared,'Нет сохранённых данных операции');await this.a.apply(clone(s.proposal));let account=clone(s.proposal);const receipt={sid:s.sid,peer:s.peer,digest:s.digest};let initial=this.syncState;if(!this.account&&this.a.initialSync){const seeded=await this.a.initialSync(account);account=seeded.account;initial=seeded.sync}else if(this.account?.data)account.data=clone(this.account.data);await this.a.write({v:1,account,receipt,sync:initial||null,recovery:s.role==='host'?this.recovery():null});this.account=account;this.receipt=receipt;this.syncState=initial||null;this.syncRecovery=null;s.applied=true;s.phase=s.role==='host'?'committing':'done';this.emit()}
 async cancel(){return this.run(async()=>{const s=this.s;if(!s)return;check(!s.localApproved&&!['committing','done'].includes(s.phase),'Операция подтверждена. Дождитесь завершения');if(s.peer)this.send('cancel').catch(()=>{});if(s.peer){await this.a.cancelLink?.(s.peer);if(!s.wasFriend)await this.a.remove(s.peer)}this.s=null;this.emit()})}
 closeDone(){check(this.s?.phase==='done','Сначала завершите операцию');this.s=null;this.emit()}
 receive(id,msg){this.serial=this.serial.then(()=>this.handle(id,msg)).catch(e=>this.fail(e));return this.serial}
 async handle(id,m){
  if(m?.t==='account-asset-v1'){this.a.receiveAsset?.(id,m);return}
  if(m?.t==='account-sync-v1'){this.syncController?.receive(id,m);return}
  if(m?.t!=='account-prototype-v1'||!SID.test(m.sid))return;
  if(m.kind==='commit'&&this.receipt?.sid===m.sid&&this.receipt.peer===id&&this.receipt.digest===m.digest){await this.a.send(id,{t:'account-prototype-v1',sid:m.sid,kind:'committed',digest:m.digest});return}
  const s=this.s;if(!s||m.sid!==s.sid)return;
  // Existing friends do not generate another native friend request. The fresh
  // invitation session and known sender bind this transport; mutual verification
  // still gates all profile exchange and both approvals gate the merge.
  if(id!==s.peer){if(s.role!=='host'||s.phase!=='invite'||s.peer||!ID.test(id)||!s.originalFriends?.includes(id)||m.kind!=='hello'||!SID.test(m.nonce)||s.exp<this.a.now())return;s.peer=id;s.wasFriend=true;s.phase='linking';}
  if(s.exp&&s.exp<this.a.now()&&!s.localApproved&&!['committing','done'].includes(s.phase)){s.phase='expired';this.emit();return}
  if(m.kind==='chunk'){if(!s.localVerified||!s.remoteVerified)return;check(SID.test(m.batch)&&/^[a-f0-9]{64}$/.test(m.hash)&&Number.isInteger(m.n)&&m.n>0&&m.n<=175&&Number.isInteger(m.i)&&m.i>=0&&m.i<m.n&&typeof m.data==='string'&&m.data.length<=24000&&/^[A-Za-z0-9_-]+$/.test(m.data),'Некорректная часть данных привязки');for(const [key,b] of this.chunkBuffers)if(this.a.now()-b.at>60000)this.chunkBuffers.delete(key);let b=this.chunkBuffers.get(m.batch);if(!b){if(this.chunkBuffers.size>=2)this.chunkBuffers.delete(this.chunkBuffers.keys().next().value);b={hash:m.hash,n:m.n,at:this.a.now(),parts:new Map()};this.chunkBuffers.set(m.batch,b)}check(b.hash===m.hash&&b.n===m.n&&(!b.parts.has(m.i)||b.parts.get(m.i)===m.data),'Несогласованные части привязки');b.parts.set(m.i,m.data);if(b.parts.size!==b.n)return;this.chunkBuffers.delete(m.batch);const encoded=Array.from({length:b.n},(_,i)=>b.parts.get(i)).join('');check(encoded.length<=4*1024*1024,'Слишком большой объём данных');const inner=this.a.decode(encoded);check(inner.t===m.t&&inner.sid===m.sid&&['snapshot','proposal'].includes(inner.kind)&&await this.a.hash(stable(inner))===b.hash,'Неверная контрольная сумма данных привязки');await this.handle(id,inner);return}
  if(m.kind==='cancel'){if(s.localApproved||s.phase==='committing'||s.phase==='done')return;if(!s.wasFriend)await this.a.remove(id);this.s=null;this.error='Второе устройство отменило подключение';this.emit();return}
  if(m.kind==='hello'&&s.role==='host'&&SID.test(m.nonce)&&['linking','verify'].includes(s.phase)){if(s.nonce&&s.nonce!==m.nonce)return;await this.startVerification(m.nonce);await this.send('hello-ok',{nonce:s.nonce});return}
  if(m.kind==='hello-ok'&&s.role==='peer'&&m.nonce===s.nonce&&s.phase==='linking'){await this.startVerification(m.nonce);return}
  if(m.kind==='verified'&&s.phrase&&m.nonce===s.nonce){s.remoteVerified=true;if(s.localVerified&&['verify','exchange'].includes(s.phase))await this.exchange();this.emit();return}
  if(!s.localVerified||!s.remoteVerified)return;
  if(m.kind==='snapshot'&&['verify','exchange','choices'].includes(s.phase)){const data=snapshot(m.snapshot);check(data.device.id===id,'Подмена устройства');if(s.remote)check(stable(s.remote)===stable(data),'Данные изменились во время привязки');s.remote=data;if(!s.local)await this.exchange();s.phase='choices';this.emit();return}
  if(m.kind==='proposal'&&s.role==='peer'&&['choices','review'].includes(s.phase)&&s.local&&s.remote){if(s.localApproved&&m.digest===s.digest)return;check(!s.localApproved,'Предложение уже подтверждено');const expected=proposal(s.remote,s.local,m.choices,m.account?.id,s.sid);check(stable(expected)===stable(m.account),'Предложение не совпадает с данными устройств');check(await this.a.hash(stable(expected))===m.digest,'Неверная контрольная сумма');s.proposal=expected;s.choices=m.choices;s.digest=m.digest;s.phase='review';this.emit();return}
  if(m.kind==='approved'&&s.proposal&&s.digest===m.digest&&s.phase==='review'){s.remoteApproved=true;await this.commitIfReady();this.emit();return}
  if(m.kind==='commit'&&s.role==='peer'&&s.localApproved&&s.digest===m.digest&&s.proposal&&['review','committing'].includes(s.phase)){s.phase='committing';await this.a.backup?.(s.sid);await this.save(this.recovery());s.prepared=true;await this.apply();await this.send('committed',{digest:s.digest});return}
  if(m.kind==='committed'&&s.role==='host'&&s.phase==='committing'&&s.applied&&m.digest===s.digest){await this.save();s.phase='done';this.emit()}
 }
 async tick(){if(this.ticking)return;this.ticking=true;try{const s=this.s;if(!s)return;if(s.exp<this.a.now()&&!s.localApproved&&!['committing','done','expired'].includes(s.phase)){s.phase='expired';this.emit();return}
  if(s.role==='peer'&&s.phase==='linking')await this.send('hello',{nonce:s.nonce});
  if(s.phase==='verify'&&s.localVerified)await this.send('verified',{nonce:s.nonce});
  if(s.phase==='exchange')await this.exchange();
  if(s.phase==='choices'&&s.local)await this.send('snapshot',{snapshot:s.local});
  if(s.phase==='review'){if(s.role==='host'&&!s.remoteApproved)await this.send('proposal',{choices:s.choices,account:s.proposal,digest:s.digest});if(s.localApproved)await this.send('approved',{digest:s.digest})}
  if(s.phase==='committing'){if(!s.prepared){await this.a.backup?.(s.sid);await this.save(this.recovery());s.prepared=true}if(!s.applied)await this.apply();await this.send(s.role==='host'?'commit':'committed',{digest:s.digest})}
 }catch(e){this.fail(e)}finally{this.ticking=false}}
}
const api={Engine,snapshot,conflicts,proposal};if(typeof module!=='undefined'&&module.exports)module.exports=api;else scope.AccountPrototype=api;
})(globalThis);

(function(scope){
'use strict';
const ID=/^[A-Za-z0-9_-]{43}$/, ACCOUNT=/^[a-f0-9]{32}$/, NONCE=/^[a-f0-9]{32}$/;
const TYPE='contact-devices-v1', copy=v=>JSON.parse(JSON.stringify(v));
const order=(a,b)=>a<b?-1:a>b?1:0;
function descriptor(value){
 if(!value||!ACCOUNT.test(value.account)||!Array.isArray(value.devices)||value.devices.length!==2||value.devices.some(d=>!d||typeof d!=='object'))return null;
 const devices=value.devices.map(d=>({id:d.id,kind:d.kind==='phone'?'phone':'desktop'})).sort((a,b)=>order(a.id,b.id));
 if(devices.some(d=>!ID.test(d.id))||devices[0].id===devices[1].id)return null;
 return {account:value.account,devices};
}
const signature=d=>d.account+'|'+d.devices.map(v=>v.id).join('|');
class Manager{
 constructor(adapter){
  this.a=adapter;this.groups=[];this.records=new Map();this.pending=new Map();this.claims=new Map();this.lastProbe=new Map();this.queue=Promise.resolve();this.busy=false;this.suppressed=null;this.lastReplica=0;
  const saved=adapter.read();
  if(saved?.v===1){const used=new Set();for(const raw of (Array.isArray(saved.groups)?saved.groups:[]).slice(0,100)){
   const group=descriptor(raw);if(!group||group.devices.some(d=>used.has(d.id)))continue;
   group.devices.forEach(d=>used.add(d.id));this.groups.push(group);
  }if(ACCOUNT.test(saved.suppressed))this.suppressed=saved.suppressed;
   for(const g of this.groups)this.records.set(signature(g),{...g,active:true,stamp:[0,'']});
   for(const r of (Array.isArray(saved.records)?saved.records:[]).slice(0,512)){const record=this.record(r);if(record)this.records.set(signature(record),record);}
   this.materialize();
  }
 }
 record(raw){const d=descriptor(raw);if(!d||typeof raw.active!=='boolean'||!Array.isArray(raw.stamp)||!Number.isSafeInteger(raw.stamp[0])||raw.stamp[0]<0||raw.stamp[0]>1e12||typeof raw.stamp[1]!=='string'||raw.stamp[1]!==''&&!ID.test(raw.stamp[1]))return null;return {...d,active:raw.active,stamp:raw.stamp};}
 materialize(){
  const used=new Set();this.groups=[];
  for(const r of [...this.records.values()].sort((a,b)=>b.stamp[0]-a.stamp[0]||order(b.stamp[1],a.stamp[1]))){if(!r.active||r.devices.some(d=>used.has(d.id)))continue;r.devices.forEach(d=>used.add(d.id));this.groups.push(descriptor(r));}
 }
 update(group,active){
  let counter=Math.max(0,...[...this.records.values()].map(r=>r.stamp[0]))+1;
  if(this.records.size>=512&&!this.records.has(signature(group)))throw Error('Слишком много связей устройств');
  if(active)for(const [key,r] of this.records)if(r.active&&key!==signature(group)&&r.devices.some(d=>group.devices.some(v=>v.id===d.id)))this.records.set(key,{...r,active:false,stamp:[counter++,this.a.self?.()||'']});
  this.records.set(signature(group),{...descriptor(group),active,stamp:[counter,this.a.self?.()||'']});this.materialize();
 }
 save(){this.a.write({v:1,groups:this.groups,records:[...this.records.values()],suppressed:this.suppressed});this.a.changed();this.lastReplica=0;}
 async replicate(){
  const account=this.a.account();if(!account||this.suppressed===account.id||this.a.now()-this.lastReplica<15000)return;
  this.lastReplica=this.a.now();
  const records=[...this.records.values()],batches=[];for(let i=0;i<records.length;i+=32)batches.push(records.slice(i,i+32));
  await Promise.allSettled(this.a.ownIds().filter(id=>id!==this.a.self?.()).flatMap(id=>batches.map(batch=>this.a.send(id,{t:TYPE,kind:'replica',account:account.id,records:batch}))));
 }
 group(id){return this.groups.find(g=>g.devices.some(d=>d.id===id));}
 ids(id){const known=new Set(this.a.friends().map(f=>f.id)),ids=(this.group(id)?.devices.map(d=>d.id)||[id]).filter(v=>known.has(v));return ids.length?ids:[id];}
 canonical(id){const ids=this.ids(id);return ids.length?ids.sort(order)[0]:id;}
 list(){
  const raw=this.a.friends(),byId=new Map(raw.map(f=>[f.id,f])),seen=new Set(),out=[];
  for(const f of raw){const id=this.canonical(f.id);if(seen.has(id))continue;seen.add(id);
   const devices=this.ids(id).map(v=>byId.get(v)).filter(Boolean),active=devices.find(d=>d.online)||devices.find(d=>d.reachable)||f;
   const label=devices.find(d=>d.renamed)||byId.get(id)||f;
   out.push({...active,id,nick:label.nick,online:devices.some(d=>d.online),checking:devices.some(d=>d.checking),reachable:devices.some(d=>d.reachable),lastSeen:Math.max(...devices.map(d=>d.lastSeen||0)),devices:devices.map(d=>({id:d.id,kind:this.group(id)?.devices.find(v=>v.id===d.id)?.kind,online:!!d.online}))});
  }return out;
 }
 route(id){const ids=this.ids(id),friends=this.a.friends();return ids.find(v=>friends.find(f=>f.id===v)?.online)||ids.find(v=>friends.find(f=>f.id===v)?.reachable)||ids[0]||id;}
 async send(id,msg){
  const ids=this.ids(id),deliver=this.a.deliver||this.a.send;
  if(ids.length<2)return deliver(this.route(id),msg);
  const results=await Promise.allSettled(ids.map(target=>deliver(target,msg)));
  const delivered=results.filter(r=>r.status==='fulfilled'&&r.value!==false&&r.value?.ok!==false).map(r=>r.value);
  return {ok:delivered.length>0,queued:delivered.length>0&&delivered.every(r=>r?.queued)};
 }
 async probe(id,force=false){
  const now=this.a.now();if(!force&&now-(this.lastProbe.get(id)||0)<15000)return;
  if(this.pending.get(id)?.until>now)return;
  const nonce=this.a.random();this.pending.set(id,{nonce,until:now+30000});this.lastProbe.set(id,now);
  await this.a.send(id,{t:TYPE,kind:'query',nonce});
 }
 async tick(){
  if(this.busy||!this.a.ready())return;this.busy=true;
  try{for(const [id,p] of this.pending)if(p.until<=this.a.now())this.pending.delete(id);
   const own=this.a.ownIds();await Promise.allSettled(this.a.friends().filter(f=>!own.includes(f.id)).map(f=>this.probe(f.id)));await this.replicate();
  }finally{this.busy=false;}
 }
 receive(id,msg){const job=this.queue.then(()=>this.handle(id,msg));this.queue=job.catch(()=>{});return job;}
 async handle(id,msg){
  if(msg?.t!==TYPE||!this.a.ready()||!this.a.friends().some(f=>f.id===id))return;
  if(msg.kind==='replica'){
   const account=this.a.account();if(!account||account.id!==msg.account||this.suppressed===account.id||!this.a.ownIds().includes(id)||id===this.a.self?.()||!Array.isArray(msg.records)||msg.records.length>512)return;
   const records=msg.records.map(raw=>this.record(raw));if(records.some(r=>!r||r.devices.some(d=>this.a.ownIds().includes(d.id))))return;
   let changed=false;
   for(const r of records){const key=signature(r),old=this.records.get(key);if(!old&&this.records.size>=512)continue;
    if(!old||r.stamp[0]>old.stamp[0]||r.stamp[0]===old.stamp[0]&&(order(r.stamp[1],old.stamp[1])>0||r.stamp[1]===old.stamp[1]&&!r.active&&old.active)){this.records.set(key,r);changed=true;}
   }if(changed){this.materialize();this.save();}return;
  }
  if(msg.kind==='unlink'){
   const g=this.group(id);if(g&&g.account===msg.account){for(const d of g.devices){this.claims.delete(d.id);this.pending.delete(d.id);}this.update(g,false);this.save();}
   if(this.a.ownIds().includes(id)&&this.a.account()?.id===msg.account){this.suppressed=msg.account;this.save();}
   return;
  }
  if(msg.kind==='query'&&NONCE.test(msg.nonce)){
   const account=this.a.account();const info=account&&account.id!==this.suppressed?descriptor({account:account.id,devices:account.devices}):null;
   await this.a.send(id,{t:TYPE,kind:'state',nonce:msg.nonce,...(info||{account:null,devices:[]})});
   if(!this.a.ownIds().includes(id))await this.probe(id);return;
  }
  if(msg.kind!=='state')return;
  const pending=this.pending.get(id);if(!pending||pending.until<=this.a.now()||pending.nonce!==msg.nonce)return;this.pending.delete(id);
  const claim=descriptor(msg);
  if(!claim||!claim.devices.some(d=>d.id===id)){
   if(msg.account===null){this.claims.delete(id);const old=this.group(id);if(old){for(const d of old.devices){this.claims.delete(d.id);this.pending.delete(d.id);}this.update(old,false);this.save();}}
   return;
  }
  if(claim.devices.some(d=>this.a.ownIds().includes(d.id)))return;
  if(this.records.get(signature(claim))?.active===false)return;
  this.claims.set(id,{value:claim,until:this.a.now()+60000});
  // Both independent authenticated channels must confirm the same membership.
  // A nickname, avatar or a unilateral account ID never grants a merge.
  const other=claim.devices.find(d=>d.id!==id).id;
  if(!this.a.friends().some(f=>f.id===other))return;
  const confirmation=this.claims.get(other);
  if(!confirmation||confirmation.until<=this.a.now()||signature(confirmation.value)!==signature(claim)){await this.probe(other);return;}
  const old=this.group(id);
  if(old&&signature(old)===signature(claim))return;
  this.update(claim,true);this.save();
 }
 async detach(){
  const account=this.a.account();if(!account)return;
  await Promise.allSettled(this.a.friends().map(f=>this.a.send(f.id,{t:TYPE,kind:'unlink',account:account.id})));
 }
}
// Read old per-device logs together; keep their files and storage locations intact.
function history(sources){
 const messages=new Map(),events=[];let serial=0;
 for(const {id,rows} of sources)for(const raw of rows){
  if(!raw||typeof raw!=='object')continue;const e=copy(raw);
  if(e.type==='status'||e.type==='op'){events.push({...e,_serial:serial++});continue;}
  if(!['text','file','call'].includes(e.type))continue;
  const key=e.mid?e.who+'|'+e.mid:'legacy|'+serial++;
  const old=messages.get(key);
  if(!old)messages.set(key,{...e,_historyId:id});
  else{if(e.file?.stored&&!old.file?.stored){old.file=e.file;old._historyId=id;}if(e.deleted)old.deleted=true;if(e.edited> (old.edited||0)){old.text=e.text;old.edited=e.edited;}if(({fail:0,queued:1,sent:2,read:3}[e.st]??-1)>({fail:0,queued:1,sent:2,read:3}[old.st]??-1))old.st=e.st;}
 }
 const all=[...messages.values()].sort((a,b)=>(Number(a.ts)||0)-(Number(b.ts)||0)||order(String(a.mid||''),String(b.mid||'')));
 events.sort((a,b)=>(Number(a.ts)||0)-(Number(b.ts)||0)||a._serial-b._serial);
 for(const e of events){
  const target=e.type==='status'?all.find(v=>v.mid===e.ref&&v.who==='me'):all.find(v=>v.mid===e.ref&&v.who===e.who)|| (e.op==='react'?all.find(v=>v.mid===e.ref):null);
  if(!target)continue;
  if(e.type==='status'){const rank={fail:0,queued:1,sent:2,read:3};if(Object.hasOwn(rank,e.st)&&(rank[e.st]>=(rank[target.st]??-1)))target.st=e.st;}
  else if(!target.deleted){
   if(e.op==='del'&&e.who===target.who){target.deleted=true;target.text='';target.react={};if(target.file)target.file={...target.file,name:'',stored:undefined};}
   else if(e.op==='edit'&&e.who===target.who&&target.type==='text'&&(!target.edited||e.ts>=target.edited)){target.text=String(e.text||'').slice(0,2000);target.edited=e.ts;}
   else if(e.op==='react'){target.react={...(target.react||{})};if(e.e)target.react[e.who]=e.e;else delete target.react[e.who];}
  }
 }return all;
}
class Fork{
 constructor(send){this.send=send;}
 async offer(fc,ids,message){
  fc.targets=[...new Set(ids)];fc.pendingTargets=new Set(fc.targets);
  const results=await Promise.allSettled(fc.targets.map(id=>this.send(id,{...message,...(fc.targets.length>1?{multi:1}:{})})));
  return {ok:results.some(r=>r.status==='fulfilled'&&r.value?.ok!==false&&r.value!==false)};
 }
 cancel(fc,except){return Promise.allSettled((fc.targets||[fc.id]).filter(id=>id!==except).map(id=>this.send(id,{t:'cancel',cid:fc.cid,...(except?{taken:1}:{})})));}
 select(fc,id,msg){
  if(fc?.dir!=='out'||!fc.targets?.includes(id)||msg.cid!==fc.cid)return false;
  if(fc.selected&&fc.selected!==id){void this.send(id,{t:'cancel',cid:fc.cid,taken:1});return false;}
  if(!fc.selected){fc.selected=id;fc.id=id;void this.cancel(fc,id);}return true;
 }
 reject(fc,id,msg){
  if(!fc?.targets?.includes(id)||msg.cid!==fc.cid)return false;
  if(fc.selected)return id!==fc.selected;
  fc.pendingTargets.delete(id);if(fc.pendingTargets.size){fc.id=[...fc.pendingTargets][0];return true;}return false;
 }
}
const api={Manager,Fork,history,descriptor};if(typeof module!=='undefined'&&module.exports)module.exports.ContactDevices=api;else scope.ContactDevices=api;
})(globalThis);
