// Persistent, local-only media reader. A queue acknowledgement is never a completed reading.
import {BufferJSON,downloadMediaMessage,proto} from '@whiskeysockets/baileys';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const DAY=86400000,MAX=64*1024*1024;
const permanent=new Set(['arquivo_acima_64mb','origem_de_midia_invalida','texto_excedeu_limite']);
export function initMedia(db){db.exec(`
 CREATE TABLE IF NOT EXISTS media_jobs(chat TEXT,id TEXT,kind TEXT NOT NULL,raw TEXT NOT NULL,caption TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'queued',attempts INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',text TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL,PRIMARY KEY(chat,id),FOREIGN KEY(chat,id) REFERENCES msgs(chat,id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS history_jobs(chat TEXT PRIMARY KEY REFERENCES chats ON DELETE CASCADE,jid TEXT NOT NULL,anchor TEXT NOT NULL,mine INTEGER NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'queued',attempts INTEGER NOT NULL DEFAULT 0,requested INTEGER NOT NULL DEFAULT 0,received INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '');
 CREATE TABLE IF NOT EXISTS history_repairs(chat TEXT PRIMARY KEY REFERENCES chats ON DELETE CASCADE,at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS history_seeds(chat TEXT PRIMARY KEY REFERENCES chats ON DELETE CASCADE,jid TEXT NOT NULL,anchor TEXT NOT NULL,mine INTEGER NOT NULL,at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS media_queue ON media_jobs(status,next);
 `);}
export function enqueueMedia(db,chat,row,kind,media){
 const id=row.key.id;if(!db.prepare('SELECT 1 FROM msgs WHERE chat=? AND id=?').get(chat,id))return;
 const raw=JSON.stringify({key:row.key,messageTimestamp:row.messageTimestamp,message:{[kind+'Message']:media}},BufferJSON.replacer);
 if(raw.length>512*1024)return;
 db.prepare(`INSERT INTO media_jobs(chat,id,kind,raw,caption,updated) VALUES(?,?,?,?,?,?) ON CONFLICT(chat,id) DO UPDATE SET raw=excluded.raw,updated=excluded.updated,next=media_jobs.next,status=media_jobs.status`).run(chat,id,kind,raw,db.prepare('SELECT body FROM message_edits WHERE chat=? AND id=?').get(chat,id)?.body??media.caption??'',Date.now());
 db.prepare('UPDATE chats SET dirty=1 WHERE id=?').run(chat);
}
export function mediaSummary(db){
 const counts={queued:0,processing:0,done:0,partial:0,retry:0,blocked:0,held:0};
 for(const r of db.prepare("SELECT j.status,count(*) n FROM media_jobs j JOIN chats c ON c.id=j.chat WHERE c.category='work' AND c.watch=1 GROUP BY j.status").all())counts[r.status]=r.n;
 const missing=db.prepare("SELECT count(*) n FROM msgs m JOIN chats c ON c.id=m.chat LEFT JOIN media_jobs j ON j.chat=m.chat AND j.id=m.id WHERE c.category='work' AND c.watch=1 AND m.media=1 AND j.id IS NULL").get().n;
 const history=db.prepare("SELECT status,count(*) n FROM history_jobs GROUP BY status").all();
 const current=db.prepare("SELECT c.name,j.kind FROM media_jobs j JOIN chats c ON c.id=j.chat WHERE j.status='processing' LIMIT 1").get();
 const stage=counts.processing?db.prepare("SELECT v FROM meta WHERE k='mediaStage'").get()?.v:null;
 return {...counts,stage,missing,total:Object.values(counts).reduce((a,b)=>a+b,0)+missing,history,current:current||null,pending:missing+counts.queued+counts.processing+counts.retry+counts.partial+counts.blocked+counts.held};
}
export function runLocal(python,script,file,kind,signal){return new Promise((resolve,reject)=>{
 const child=spawn('/usr/bin/nice',['-n','10',python,'-I','-B',script,file,kind],{stdio:['ignore','pipe','ignore'],signal,env:{...process.env,OMP_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2',VECLIB_MAXIMUM_THREADS:'2',TOKENIZERS_PARALLELISM:'false'}});
 let out='',settled=false;const finish=(e,v)=>{if(settled)return;settled=true;clearTimeout(timer);e?reject(e):resolve(v);};
 const timer=setTimeout(()=>{child.kill('SIGKILL');finish(Error('leitura_excedeu_tempo'));},300000);timer.unref?.();
 child.stdout.on('data',b=>{out+=b;if(out.length>1024*1024){child.kill('SIGKILL');finish(Error('texto_excedeu_limite'));}});
 child.on('error',()=>finish(Error('leitor_local_indisponivel')));child.on('close',code=>{try{if(code!==0)throw Error();const r=JSON.parse(out);if(typeof r.text!=='string'||!['done','partial'].includes(r.status))throw Error();finish(null,r);}catch{finish(Error('leitura_local_inconclusiva'));}});
 });}
export function mediaFailure(e){
 const code=Number(e?.output?.statusCode||e?.status||0);
 if([404,410].includes(code))return 'arquivo_expirado_no_whatsapp';
 if(code===408||['AbortError','TimeoutError'].includes(e?.name))return 'recuperacao_do_celular_expirou';
 return ['arquivo_acima_64mb','origem_de_midia_invalida','texto_excedeu_limite','leitor_local_indisponivel','leitura_excedeu_tempo','leitura_local_inconclusiva','recuperacao_do_celular_expirou','download_excedeu_tempo'].includes(e?.message)?e.message:'download_nao_disponivel';
}
export async function deadline(promise,ms,reason){
 let expired=false,timer;const watched=Promise.resolve(promise).then(value=>{if(expired)value?.destroy?.();return value;});
 try{return await Promise.race([watched,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error(reason));},ms);})]);}finally{clearTimeout(timer);}
}
export class MediaProcessor{
 constructor(store,bridge,{python,script,extract=runLocal,download=downloadMediaMessage}={}){this.s=store;this.b=bridge;this.python=python;this.script=script;this.extract=extract;this.download=download;this.busy=false;this.jobsStarted=0;this.closed=false;this.abort=new AbortController();store.db.prepare("UPDATE media_jobs SET status='queued' WHERE status='processing'").run();store.db.exec("UPDATE media_jobs SET status='blocked',next=0 WHERE status='retry' AND error IN ('arquivo_acima_64mb','origem_de_midia_invalida','texto_excedeu_limite')");
 if(store.meta('mediaTransportRevision')!=='2'){store.db.exec("UPDATE media_jobs SET next=0,attempts=0 WHERE status='retry'");store.meta('mediaTransportRevision','2');}}
 async pump(){
  if(this.busy||this.closed||!this.b.ownerConnected()||this.s.meta('monitorEnabled')!=='1')return false;
  const db=this.s.db,j=db.prepare("SELECT j.* FROM media_jobs j JOIN chats c ON c.id=j.chat WHERE c.category='work' AND c.watch=1 AND j.status IN ('queued','retry') AND j.next<=? ORDER BY CASE WHEN j.kind='audio' AND (j.status='queued' OR ?=1) THEN 0 WHEN j.status='queued' THEN 1 ELSE 2 END,j.attempts,CASE j.kind WHEN 'audio' THEN 0 WHEN 'video' THEN 1 ELSE 2 END,(SELECT at FROM msgs WHERE chat=j.chat AND id=j.id) DESC LIMIT 1").get(Date.now(),+(this.jobsStarted%3===0));
  if(!j)return false;this.jobsStarted++;this.busy=true;let dir;
  try{
   db.prepare("UPDATE media_jobs SET status='processing',attempts=attempts+1,updated=? WHERE chat=? AND id=?").run(Date.now(),j.chat,j.id);
   this.s.meta('mediaStage','downloading');
   let row=proto.WebMessageInfo.fromObject(JSON.parse(j.raw,BufferJSON.reviver));const media=row.message[j.kind+'Message'];
   if(Number(media.fileLength)>MAX)throw Error('arquivo_acima_64mb');
   // Trust only WhatsApp media transport, never a URL supplied in message text.
   if(media.url){const u=new URL(media.url);if(u.protocol!=='https:'||!/(^|\.)(whatsapp\.net|whatsapp\.com)$/.test(u.hostname))throw Error('origem_de_midia_invalida');}
   const signal=AbortSignal.any([this.abort.signal,AbortSignal.timeout(60000)]);
   const options={options:{signal}};
   let stream;
   try{stream=await deadline(this.download(row,'stream',options),45000,'download_excedeu_tempo');}
   catch(e){
    // Baileys rc14 throws Boom.output.statusCode; its built-in .status check misses 404/410.
    const status=Number(e?.output?.statusCode||e?.status);
    if(![404,410].includes(status)||!this.b.socket?.updateMediaMessage)throw e;
    this.s.meta('mediaStage','recovering');
    row=await deadline(this.b.socket.updateMediaMessage(row),25000,'recuperacao_do_celular_expirou');
    db.prepare('UPDATE media_jobs SET raw=? WHERE chat=? AND id=?').run(JSON.stringify(row,BufferJSON.replacer),j.chat,j.id);
    stream=await deadline(this.download(row,'stream',{options:{signal:AbortSignal.any([this.abort.signal,AbortSignal.timeout(45000)])}}),45000,'download_excedeu_tempo');
   }
   const chunks=[];let size=0;const streamTimer=setTimeout(()=>stream.destroy?.(Error('download_excedeu_tempo')),45000);try{for await(const b of stream){size+=b.length;if(size>MAX)throw Error('arquivo_acima_64mb');chunks.push(b);}}finally{clearTimeout(streamTimer);stream.destroy?.();}
   if(this.closed)throw Error('leitura_interrompida');
   dir=await mkdtemp(join(tmpdir(),'atendivo-media-'));const file=join(dir,'source');await writeFile(file,Buffer.concat(chunks),{mode:0o600});chunks.length=0;
   this.s.meta('mediaStage','extracting');
   const result=await this.extract(this.python,this.script,file,j.kind,this.abort.signal);
   const text=result.text.trim();if(text.length>120000)throw Error('texto_excedeu_limite');
   // A deleted message/category cannot be resurrected by an in-flight download.
   this.s.tx(()=>{const allowed=db.prepare("SELECT 1 FROM msgs m JOIN chats c ON c.id=m.chat WHERE m.chat=? AND m.id=? AND c.category='work' AND c.watch=1").get(j.chat,j.id);if(!allowed)return;
    db.prepare('UPDATE media_jobs SET status=?,text=?,error=?,updated=? WHERE chat=? AND id=?').run(result.status,text,String(result.reason||'').slice(0,120),Date.now(),j.chat,j.id);
    const caption=db.prepare('SELECT caption FROM media_jobs WHERE chat=? AND id=?').get(j.chat,j.id)?.caption||'';
    if(text)db.prepare('UPDATE msgs SET body=?,ai=NULL WHERE chat=? AND id=?').run([caption,text].filter(Boolean).join('\n\n'),j.chat,j.id);
    db.prepare('UPDATE chats SET dirty=1 WHERE id=?').run(j.chat);
   });this.s.scan();return true;
  }catch(e){const reason=mediaFailure(e),status=permanent.has(reason)?'blocked':j.attempts+1>=5?'held':'retry';db.prepare("UPDATE media_jobs SET status=?,next=?,error=?,updated=? WHERE chat=? AND id=?").run(status,status==='retry'?Date.now()+Math.min(3600000,60000*2**Math.min(j.attempts,6)):0,reason,Date.now(),j.chat,j.id);return false;
  }finally{if(dir)await rm(dir,{recursive:true,force:true});this.busy=false;}
 }
 resumeHeld(){return this.s.db.prepare("UPDATE media_jobs SET status='queued',next=0,attempts=0 WHERE status='held'").run().changes;}
 stop(){this.closed=true;this.abort.abort();}
}
// Re-fetch original descriptors and surrounding text from the paired phone, not from a browser.
export class ConversationScanner{
 constructor(store,bridge){this.s=store;this.b=bridge;this.busy=false;this.closed=false;bridge.onHistory=e=>this.received(e);bridge.onAnchor=(...args)=>this.seed(...args);
  store.db.prepare("UPDATE history_jobs SET status='retry',requested=0,error='retomada_apos_reinicio' WHERE status='waiting'").run();}
 seed(chat,jid,row){
  if(!row?.key?.id || row.key.remoteJid!==jid || !Number.isSafeInteger(Number(row.messageTimestamp)*1000) || Number(row.messageTimestamp)<=0)return;
  this.nextInventory=0;this.s.db.prepare("INSERT INTO history_seeds VALUES(?,?,?,?,?) ON CONFLICT(chat) DO UPDATE SET anchor=excluded.anchor,mine=excluded.mine,at=excluded.at WHERE excluded.at>history_seeds.at").run(chat,jid,row.key.id,+!!row.key.fromMe,Number(row.messageTimestamp)*1000);
 }
 schedule(){
  const db=this.s.db,now=Date.now(),count=this.b.groupIds?.size||0;
  if(this.nextInventory>now && this.lastGroupCount===count)return;
  this.nextInventory=now+30000;this.lastGroupCount=count;
  for(const [chat,jid] of this.b.groupIds||[]){
   if(!db.prepare("SELECT 1 FROM chats WHERE id=? AND category='work' AND watch=1").get(chat))continue;
   const m=db.prepare("SELECT id,mine,at FROM msgs WHERE chat=? UNION ALL SELECT anchor AS id,mine,at FROM history_seeds WHERE chat=? ORDER BY at DESC LIMIT 1").get(chat,chat);
   if(!m){db.prepare("INSERT OR IGNORE INTO history_jobs(chat,jid,anchor,mine,at,status,error) VALUES(?,?,'',0,0,'needs_anchor','aguardando_primeira_referencia_real')").run(chat,jid);continue;}
   db.prepare("INSERT INTO history_jobs(chat,jid,anchor,mine,at) VALUES(?,?,?,?,?) ON CONFLICT(chat) DO UPDATE SET anchor=excluded.anchor,mine=excluded.mine,at=excluded.at,status='queued',error='' WHERE history_jobs.status='needs_anchor'").run(chat,jid,m.id,m.mine,m.at+1000);
   // A completed cursor does not prove the media descriptors were restored. Start
   // at a real newer message and walk back, at most once a day for each group.
   const job=db.prepare("SELECT status FROM history_jobs WHERE chat=?").get(chat);
   if(job?.status==='window_read' && !db.prepare('SELECT 1 FROM history_repairs WHERE chat=? AND at>?').get(chat,now-DAY)
      && db.prepare('SELECT 1 FROM msgs m LEFT JOIN media_jobs j ON j.chat=m.chat AND j.id=m.id WHERE m.chat=? AND m.media=1 AND j.id IS NULL AND m.at>=? LIMIT 1').get(chat,now-30*DAY)){
     this.s.tx(()=>{db.prepare("UPDATE history_jobs SET anchor=?,mine=?,at=?,status='queued',attempts=0,error='recuperando_descritores' WHERE chat=?").run(m.id,m.mine,m.at+1000,chat);db.prepare('INSERT OR REPLACE INTO history_repairs VALUES(?,?)').run(chat,now);});
   }
  }
 }
 received(e){
  if(e.syncType!=null && e.syncType!==proto.HistorySync.HistorySyncType.ON_DEMAND)return;
  const db=this.s.db,byChat=new Map();for(const m of e.messages||[]){const chat=this.b.reader.cid(m.key?.remoteJid);if(!byChat.has(chat))byChat.set(chat,[]);byChat.get(chat).push(m);}
  for(const [chat,rows] of byChat){const j=db.prepare("SELECT * FROM history_jobs WHERE chat=? AND status='waiting'").get(chat);if(!j)continue;
   const sorted=rows.filter(m=>m.key?.id&&Number(m.messageTimestamp)>0).sort((a,b)=>Number(a.messageTimestamp)-Number(b.messageTimestamp));const first=sorted[0];if(!first)continue;const at=Number(first.messageTimestamp)*1000;
   const progressed=at<j.at,cutoff=Date.now()-30*DAY;
   db.prepare('UPDATE history_jobs SET anchor=?,mine=?,at=?,status=?,received=received+?,attempts=CASE WHEN ? THEN 0 ELSE attempts END,error=? WHERE chat=?').run(progressed?first.key.id:j.anchor,progressed?+!!first.key.fromMe:j.mine,progressed?at:j.at,at<=cutoff?'window_read':progressed?'queued':'partial',rows.length,+progressed,progressed?'':'historico_sem_pagina_anterior',chat);
  }
 }
 async pump(){
  if(this.closed||this.busy||!this.b.ownerConnected()||this.s.meta('monitorEnabled')!=='1'||!this.b.socket.fetchMessageHistory)return;
  this.schedule();const db=this.s.db,now=Date.now();
  db.prepare("UPDATE history_jobs SET status='retry',error='aguardando_historico_do_celular' WHERE status='waiting' AND requested<?").run(now-60000);
  if(db.prepare("SELECT 1 FROM history_jobs WHERE status='waiting'").get())return;
  const j=db.prepare("SELECT h.* FROM history_jobs h JOIN chats c ON c.id=h.chat WHERE c.category='work' AND c.watch=1 AND h.chat IN (SELECT value FROM json_each(?)) AND (h.status='queued' OR (h.status='retry' AND h.requested<?) OR (h.status='partial' AND h.requested<?)) ORDER BY h.attempts,c.last DESC LIMIT 1").get(JSON.stringify([...(this.b.groupIds||new Map()).keys()]),now-30*60000,now-6*3600000);
  if(!j)return;this.busy=true;
  try{db.prepare("UPDATE history_jobs SET status='waiting',attempts=attempts+1,requested=? WHERE chat=?").run(now,j.chat);await deadline(this.b.socket.fetchMessageHistory(100,{remoteJid:j.jid,id:j.anchor,fromMe:!!j.mine},j.at),30000,'historico_timeout');}
  catch{db.prepare("UPDATE history_jobs SET status='retry',error='solicitacao_historico_falhou' WHERE chat=?").run(j.chat);}finally{this.busy=false;}
 }
 stop(){this.closed=true;}
}
