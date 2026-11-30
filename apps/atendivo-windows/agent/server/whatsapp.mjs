import makeSocket,{initAuthCreds,BufferJSON,proto,Browsers,DisconnectReason} from '@whiskeysockets/baileys';
import QR from 'qrcode';
import pino from 'pino';
import {key} from './store.mjs';
import {DAY} from './rules.mjs';
const clean=j=>typeof j==='string'?j.replace(/:\d+@/,'@'):'';
const pn=j=>/^\d{6,15}@s\.whatsapp\.net$/.test(j);
const lid=j=>/^\d+@lid$/.test(j);
const group=j=>/^[\d-]+@g\.us$/.test(j);
const selfSet=user=>new Set([clean(user?.id),clean(user?.lid),clean(user?.phoneNumber)].filter(Boolean));
export function selfAddress(user) {
  const a=clean(user?.id); if(!pn(a)) throw Error('Identidade própria não confirmada.');return a;
}
export async function notifySelf(){throw Error('WhatsApp em modo somente leitura.');}
export function sqlAuth(store) {
  const db=store.db,get=k=>{const v=db.prepare('SELECT v FROM auth WHERE k=?').get(k)?.v;return v?JSON.parse(v,BufferJSON.reviver):undefined;};
  const put=(k,v)=>v==null?db.prepare('DELETE FROM auth WHERE k=?').run(k):db.prepare('INSERT OR REPLACE INTO auth VALUES(?,?)').run(k,JSON.stringify(v,BufferJSON.replacer));
  const creds=get('creds')||initAuthCreds();
  return {state:{creds,keys:{
    async get(t,ids){const out={};for(const id of ids){let v=get(JSON.stringify([t,id]));if(v&&t==='app-state-sync-key')v=proto.Message.AppStateSyncKeyData.fromObject(v);if(v)out[id]=v;}return out;},
    async set(data){store.tx(()=>{for(const [t,rows] of Object.entries(data))for(const [id,v] of Object.entries(rows||{}))put(JSON.stringify([t,id]),v);});}
  }},save:()=>put('creds',creds)};
}
export class Reader {
  constructor(store){this.s=store;this.names=new Map();store.db.exec('CREATE TABLE IF NOT EXISTS aliases(k TEXT PRIMARY KEY,v TEXT NOT NULL)');}
  cid(j){const h=key(clean(j));return this.s.db.prepare('SELECT v FROM aliases WHERE k=?').get(h)?.v||h;}
  learn(a,b){
    a=clean(a);b=clean(b);const l=lid(a)?a:lid(b)?b:'',p=pn(a)?a:pn(b)?b:'';
    if(!l||!p)return;const src=key(l),dst=key(p),db=this.s.db;
    if(this.cid(l)===dst)return;
    if(this.names.has(src)&&!this.names.has(dst))this.names.set(dst,this.names.get(src));
    db.prepare('INSERT OR REPLACE INTO aliases VALUES(?,?)').run(src,dst);
    const old=db.prepare('SELECT * FROM chats WHERE id=?').get(src);if(!old)return;
    const current=db.prepare('SELECT * FROM chats WHERE id=?').get(dst);
    this.s.chat(dst,current?.name||old.name,old.kind);
    if(old.manual&&!current?.manual)this.s.setCategory(dst,old.category);
    db.prepare('UPDATE OR IGNORE msgs SET chat=? WHERE chat=?').run(dst,src);
    for(const c of db.prepare('SELECT * FROM cases WHERE chat=?').all(src)){
      const nid=key(JSON.stringify([dst,c.mid,c.type]));
      db.prepare('INSERT INTO cases VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET done=max(done,excluded.done),notified=max(notified,excluded.notified)').run(nid,dst,c.mid,c.type,c.opened,c.ready,c.due,c.active,c.done,c.notified);
    }
    db.prepare('UPDATE chats SET dirty=1,last=max(last,?) WHERE id=?').run(old.last,dst);
    db.prepare('DELETE FROM chats WHERE id=?').run(src);
  }
  contact(c,user){
    this.learn(c.lid,c.phoneNumber||c.id);this.learn(c.id,c.phoneNumber);
    const j=clean(c.id),name=c.name||c.verifiedName||c.notify;if((!pn(j)&&!lid(j))||!name||selfSet(user).has(j))return;
    const id=this.cid(j);this.names.set(id,name);this.s.db.prepare('UPDATE chats SET name=?,dirty=1 WHERE id=? AND name!=?').run(name,id,name);
  }
  room(r,user){
    const j=clean(r.id);if((!group(j)&&!pn(j)&&!lid(j))||selfSet(user).has(j))return;
    const id=this.cid(j);this.s.chat(id,r.subject||r.name||this.names.get(id)||'',group(j)?'group':'direct');
  }
  message(row,user,now=Date.now()){
    const k=row.key||{},j=clean(k.remoteJid),alt=clean(k.remoteJidAlt),self=selfSet(user);
    if(!self.size||(!pn(j)&&!lid(j)&&!group(j))||self.has(j)||self.has(alt)||!k.id)return;
    this.learn(j,alt);this.learn(k.participant,k.participantAlt);
    const msg=row.message||{},chat=this.cid(j);
    if(msg.protocolMessage?.type===0){const revoked=msg.protocolMessage.key?.id;if(revoked)this.s.forget(chat,revoked);return;}
    const at=Number(row.messageTimestamp)*1000;
    if(!Number.isSafeInteger(at)||at<now-30*DAY||at>now+300000)return;
    if(msg.ephemeralMessage||msg.viewOnceMessage||msg.viewOnceMessageV2||msg.viewOnceMessageV2Extension)return;
    const media=msg.documentMessage||msg.imageMessage||msg.videoMessage||msg.audioMessage;
    const ctx=(msg.extendedTextMessage||media)?.contextInfo||{};
    if(ctx.expiration||media?.viewOnce||row.ephemeralDuration)return;
    const body=msg.conversation||msg.extendedTextMessage?.text||media?.caption||(media?'[Mídia sem transcrição]':'');
    if(!body || (k.fromMe && body.startsWith('Atendivo · Radar da agência\n')))return;
    if([...self].some(s=>this.cid(s)===chat))return;
    const isGroup=group(j),id=this.cid(j);
    const known=this.names.get(id);
    // Não use o nome do remetente como título do grupo nem sobrescreva o nome do contato salvo.
    const prior=this.s.db.prepare('SELECT name FROM chats WHERE id=?').get(id)?.name;
    const fallback=!isGroup&&!k.fromMe?row.pushName:'';
    this.s.chat(id,known||prior||fallback||'',isGroup?'group':'direct');
    const quoted=ctx.stanzaId||'',participant=clean(ctx.participant);
    const wasMine=!!(quoted&&this.s.db.prepare('SELECT mine FROM msgs WHERE chat=? AND id=?').get(id,quoted)?.mine);
    const directed=(ctx.mentionedJid||[]).some(x=>self.has(clean(x)))||self.has(participant)||wasMine;
    const mentions=(ctx.mentionedJid||[]).map(clean).filter(Boolean);const addressed=participant||(mentions.length===1?mentions[0]:'');
    const target=addressed&&!self.has(addressed)?this.cid(addressed):'';
    this.s.ingest({chat:id,id:k.id,mine:k.fromMe,body,at,sender:isGroup&&k.participant?this.cid(k.participant):id,quoted,target,directed,media:!!media});
  }
}
export class Bridge {
  constructor(store,factory=makeSocket){
    this.s=store;this.factory=factory;this.reader=new Reader(store);this.state='idle';this.qr=null;this.timer=null;this.attempt=0;this.socket=null;this.generation=0;this.groupSync=null;this.onIngest=null;
  }
  status(){return {state:this.state,groupSync:this.groupSync,groupStatus:this.s.meta('groupStatus')||'pending',history:this.s.meta('history')||'pending'};}
  getQR(){return this.qr&&Date.now()<this.qr.expires?this.qr:null;}
  ownerConnected(){try{return this.state==='online' && key(selfAddress(this.socket?.user))===this.s.meta('owner');}catch{return false;}}
  canSend(){return false;}
  async send(){throw Error('WhatsApp em modo somente leitura.');}
  resume(){if(sqlAuth(this.s).state.creds.me?.id||this.s.meta('monitorEnabled')==='1')this.connect();}
  connect(){
    if(this.socket||this.timer||this.state==='mismatch')return;
    const epoch=++this.generation,auth=sqlAuth(this.s);
    this.state='connecting';this.qr=null;
    let sock;try{sock=this.factory({auth:auth.state,logger:pino({level:'silent'}),browser:Browsers.ubuntu('Desktop'),markOnlineOnConnect:false,syncFullHistory:true,printQRInTerminal:false,getMessage:async()=>undefined});}catch{this.state='error';return;}
    this.socket=sock;
    const current=()=>this.socket===sock&&epoch===this.generation;
    const allowed=()=>{if(!current()||!sock.user?.id)return false;try{const a=key(selfAddress(sock.user));return !this.s.meta('owner')||this.s.meta('owner')===a;}catch{return false;}};
    const on=(n,fn)=>sock.ev.on(n,e=>{if(!allowed())return;try{this.s.tx(()=>fn(e));this.onIngest?.(n);}catch{this.s.meta('ingestStatus','incomplete');}});
    sock.ev.on('creds.update',()=>{if(current())auth.save();});
    on('contacts.upsert',rows=>rows.forEach(r=>this.reader.contact(r,sock.user)));
    on('contacts.update',rows=>rows.forEach(r=>this.reader.contact(r,sock.user)));
    for(const n of ['chats.upsert','chats.update','groups.upsert','groups.update'])on(n,rows=>rows.forEach(r=>this.reader.room(r,sock.user)));
    on('messaging-history.set',e=>{for(const m of e.lidPnMappings||[])this.reader.learn(m.lid,m.pn);
      for(const r of e.contacts||[])this.reader.contact(r,sock.user);for(const r of e.chats||[])this.reader.room(r,sock.user);
      for(const r of [...(e.messages||[])].sort((a,b)=>Number(a.messageTimestamp)-Number(b.messageTimestamp)))this.reader.message(r,sock.user);
      this.s.meta('history',e.isLatest?'received':'partial');});
    on('messages.upsert',e=>e.messages.forEach(r=>this.reader.message(r,sock.user)));
    on('messages.delete',e=>{for(const k of e.keys||[])this.s.forget(this.reader.cid(k.remoteJid),k.id);if(e.all&&e.jid)this.s.db.prepare('DELETE FROM chats WHERE id=?').run(this.reader.cid(e.jid));});
    on('chats.delete',rows=>rows.forEach(j=>this.s.db.prepare('DELETE FROM chats WHERE id=?').run(this.reader.cid(j))));
    on('messages.update',rows=>{for(const r of rows){if(r.update.message===null||r.update.message?.protocolMessage?.type===0)this.s.forget(this.reader.cid(r.key.remoteJid),r.update.message?.protocolMessage?.key?.id||r.key.id);else if(r.update.message?.editedMessage||r.update.message?.protocolMessage?.editedMessage){this.s.forget(this.reader.cid(r.key.remoteJid),r.key.id);}}});
    sock.ev.on('connection.update',async u=>{
      if(!current())return;
      if(u.qr){const version=Symbol();this.qrVersion=version;this.state='qr';this.qr=null;
        try{const image=await QR.toDataURL(u.qr,{margin:4,width:320,errorCorrectionLevel:'M'});
        if(current()&&this.state==='qr'&&version===this.qrVersion)this.qr={image,expires:Date.now()+45000};}catch{}}
      if(u.connection==='open'&&current()){
        let owner;try{owner=key(selfAddress(sock.user));}catch{}
        if(!owner||(this.s.meta('owner')&&this.s.meta('owner')!==owner)){this.stop();this.state='mismatch';return;}
        this.s.meta('owner',owner);this.attempt=0;this.state='online';this.qr=null;await this.groups();
      }
      if(u.connection==='close'&&current()){
        this.socket=null;this.qr=null;const code=u.lastDisconnect?.error?.output?.statusCode;
        if(code===DisconnectReason.loggedOut||code===DisconnectReason.badSession){this.s.db.exec('DELETE FROM auth');this.state='relink';return;}
        if(code===DisconnectReason.connectionReplaced){this.state='relink';return;}
        const paired=!!auth.state.creds.me?.id;
        if(!paired && code!==DisconnectReason.restartRequired && this.s.meta('monitorEnabled')!=='1'){this.state='idle';return;}
        this.state='reconnecting';const wait=Math.min(60000,1000*2**Math.min(this.attempt++,6));
        this.timer=setTimeout(()=>{this.timer=null;this.connect();},wait);this.timer.unref?.();
      }
    });
  }
  async groups(){
    const sock=this.socket;if(!this.ownerConnected())return;
    try{const rows=await sock.groupFetchAllParticipating();if(this.socket!==sock||!this.ownerConnected())return;this.s.tx(()=>Object.values(rows).forEach(r=>this.reader.room(r,sock.user)));this.groupSync=Date.now();this.s.meta('groupStatus','ok');}
    catch{this.s.meta('groupStatus','partial');}
  }
  pair(){
    if(this.state==='online'&&this.ownerConnected())return;
    if((this.state==='qr'&&this.getQR())||this.state==='connecting')return;
    if(this.socket||this.timer)this.stop();
    this.connect();
  }
  stop(){this.generation++;clearTimeout(this.timer);this.timer=null;const s=this.socket;this.socket=null;this.qr=null;this.state='idle';if(s)s.end(undefined);}
}
