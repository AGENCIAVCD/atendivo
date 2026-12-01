import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {classify,derive,DAY,MIN,PERIOD,labels} from './rules.mjs';
import {initMedia,mediaSummary} from './media.mjs';
import {revisaoCarteira} from './regra-carteira.mjs';
export const key=s=>createHash('sha256').update(String(s)).digest('hex').slice(0,32);
export class Store {
  constructor(file=':memory:') {
    this.db=new DatabaseSync(file);this.db.exec(`
    PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth(k TEXT PRIMARY KEY,v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,category TEXT DEFAULT 'review',manual INTEGER DEFAULT 0,watch INTEGER DEFAULT 0,ai INTEGER DEFAULT 0,dirty INTEGER DEFAULT 1,last INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS msgs(chat TEXT REFERENCES chats ON DELETE CASCADE,id TEXT,mine INTEGER,body TEXT,at INTEGER,sender TEXT,quoted TEXT,target TEXT,directed INTEGER,media INTEGER,ai TEXT,PRIMARY KEY(chat,id));
    CREATE TABLE IF NOT EXISTS excluded_rooms(chat TEXT PRIMARY KEY REFERENCES chats ON DELETE CASCADE,was_watch INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS message_edits(chat TEXT REFERENCES chats ON DELETE CASCADE,id TEXT,stamp INTEGER,body TEXT NOT NULL,PRIMARY KEY(chat,id));
    CREATE INDEX IF NOT EXISTS msgtime ON msgs(chat,at);
    CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY,chat TEXT REFERENCES chats ON DELETE CASCADE,mid TEXT,type TEXT,opened INTEGER,ready INTEGER,due INTEGER,active INTEGER DEFAULT 1,done INTEGER DEFAULT 0,notified INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS bycase ON cases(active,done,ready);
    CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY,at INTEGER,state TEXT,count INTEGER);
    CREATE TABLE IF NOT EXISTS team_members(id TEXT PRIMARY KEY,name TEXT NOT NULL,sender TEXT,active INTEGER NOT NULL DEFAULT 1,updated INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS team_sender ON team_members(sender) WHERE sender IS NOT NULL AND active=1;
    CREATE TABLE IF NOT EXISTS participant_labels(sender TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS participant_roles(sender TEXT NOT NULL,scope TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('agency','client')),source TEXT NOT NULL,PRIMARY KEY(sender,scope));
    CREATE TABLE IF NOT EXISTS local_decisions(case_id TEXT PRIMARY KEY,mode TEXT NOT NULL CHECK(mode IN ('adiado','resolvido')),until INTEGER NOT NULL);
    `);
    initMedia(this.db);
    if(this.meta("rulesRevision")!==revisaoCarteira.versao)this.tx(()=>{this.db.exec("UPDATE chats SET dirty=1");this.meta("rulesRevision",revisaoCarteira.versao);});
  }
  tx(fn){this.db.exec('BEGIN IMMEDIATE');try{const v=fn();this.db.exec('COMMIT');return v;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  meta(k,v){ if (v===undefined) return this.db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v; this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k,String(v)); }
  chat(id,name,kind='direct') {
    this.db.prepare(`INSERT INTO chats(id,name,kind) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=coalesce(nullif(excluded.name,''),chats.name),dirty=CASE WHEN excluded.name!='' AND excluded.name!=chats.name THEN 1 ELSE chats.dirty END`).run(id,(name||'').slice(0,110),kind);
  }
  ingest(m) {
    if(!m.id||!m.chat||!Number.isSafeInteger(m.at)||m.at<=0) return false;
    const edit=this.db.prepare('SELECT body FROM message_edits WHERE chat=? AND id=?').get(m.chat,m.id);
    const result=this.db.prepare('INSERT INTO msgs(chat,id,mine,body,at,sender,quoted,target,directed,media) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(chat,id) DO UPDATE SET body=excluded.body WHERE excluded.media=0 AND length(excluded.body)>length(msgs.body)').run(m.chat,String(m.id),+!!m.mine,String(edit?.body??m.body??'').slice(0,120000),m.at,m.sender||'',m.quoted||'',m.target||'',+!!m.directed,+!!m.media);
    if(result.changes) this.db.prepare('UPDATE chats SET dirty=1,last=max(last,?) WHERE id=?').run(m.at,m.chat);
    return !!result.changes;
  }
  applyEdit(chat,id,text,stamp){
    if(!chat||!id||typeof text!=='string'||!text.trim()||!Number.isSafeInteger(stamp)||stamp<=0)return false;
    const body=text.slice(0,120000),db=this.db;
    const accepted=db.prepare('INSERT INTO message_edits VALUES(?,?,?,?) ON CONFLICT(chat,id) DO UPDATE SET stamp=excluded.stamp,body=excluded.body WHERE excluded.stamp>message_edits.stamp OR (excluded.stamp=message_edits.stamp AND excluded.body!=message_edits.body)').run(chat,id,stamp,body).changes;
    if(!accepted)return false;
    db.prepare('UPDATE media_jobs SET caption=? WHERE chat=? AND id=?').run(body,chat,id);
    const extracted=db.prepare('SELECT text FROM media_jobs WHERE chat=? AND id=?').get(chat,id)?.text;
    db.prepare('UPDATE msgs SET body=?,ai=NULL WHERE chat=? AND id=?').run(extracted?body+'\n\n'+extracted:body,chat,id);
    db.prepare('UPDATE chats SET dirty=1 WHERE id=?').run(chat);return true;
  }
  forget(chat,id) {
    this.db.prepare('DELETE FROM message_edits WHERE chat=? AND id=?').run(chat,id);
    this.db.prepare('DELETE FROM msgs WHERE chat=? AND id=?').run(chat,id);
    this.db.prepare('DELETE FROM cases WHERE chat=? AND mid=?').run(chat,id);
    this.db.prepare('UPDATE chats SET dirty=1 WHERE id=?').run(chat);
  }
  setCategory(id,cat) {
    if (!['work','personal','review','auto'].includes(cat)) throw Error('Categoria inválida.');
    return this.db.prepare('UPDATE chats SET category=?,manual=?,ai=CASE WHEN ?=\'work\' THEN ai ELSE 0 END,dirty=1 WHERE id=?').run(cat==='auto'?'review':cat,+(cat!=='auto'),cat,id).changes;
  }
  watch(id,flag){return this.db.prepare("UPDATE chats SET watch=?,dirty=1 WHERE id=? AND kind='group' AND category='work'").run(+flag,id).changes;}
  allowAI(id,flag){return this.db.prepare("UPDATE chats SET ai=? WHERE id=? AND category='work' AND manual=1").run(+flag,id).changes;}
  resolve(id){return this.tx(()=>{this.db.prepare('DELETE FROM local_decisions WHERE case_id=?').run(id);return this.db.prepare('UPDATE cases SET done=1 WHERE id=? AND active=1 AND done=0').run(id).changes;});}
  decide(id,mode,until=Date.now()+60*MIN){
    if(mode==='limpar')return this.db.prepare('DELETE FROM local_decisions WHERE case_id=?').run(id).changes>0;
    if(mode==='resolvido')until=0;
    else if(mode!=='adiado')return false;
    if(mode==='adiado'&&(!Number.isSafeInteger(until)||until<=Date.now()||until>Date.now()+30*DAY))return false;
    const open=this.db.prepare('SELECT 1 FROM cases WHERE id=? AND active=1 AND done=0').get(id);if(!open)return false;
    this.db.prepare('INSERT OR REPLACE INTO local_decisions(case_id,mode,until) VALUES(?,?,?)').run(id,mode,until);return true;
  }
  snooze(id,until=Date.now()+60*MIN){
    if(!Number.isSafeInteger(until)||until<=Date.now()||until>Date.now()+30*DAY)return false;
    const open=this.db.prepare('SELECT 1 FROM cases WHERE id=? AND active=1 AND done=0').get(id);if(!open)return false;
    this.db.prepare("INSERT OR REPLACE INTO local_decisions(case_id,mode,until) VALUES(?,'adiado',?)").run(id,until);return true;
  }
  unsnooze(id){return this.db.prepare('DELETE FROM local_decisions WHERE case_id=?').run(id).changes>0;}
  setParticipantRole(sender,role,scope='*',source='manual') {
    if(!/^[a-f0-9]{32}$/.test(sender) || !['agency','client','unknown'].includes(role) || (scope!=='*'&&!/^[a-f0-9]{32}$/.test(scope)))throw Error('Papel inválido.');
    return this.tx(()=>{
      if(role==='unknown')this.db.prepare('DELETE FROM participant_roles WHERE sender=? AND scope=?').run(sender,scope);
      else this.db.prepare('INSERT OR REPLACE INTO participant_roles VALUES(?,?,?,?)').run(sender,scope,role,String(source).slice(0,200));
      this.db.exec("UPDATE chats SET dirty=1 WHERE kind='group'");
    });
  }
  canonicalSender(id) {
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='aliases'").get())return id;
    const seen=new Set();let next;while(!seen.has(id)&&(next=this.db.prepare('SELECT v FROM aliases WHERE k=?').get(id)?.v)){seen.add(id);id=next;}return id;
  }
  teamList() {
    const members=this.db.prepare('SELECT id,name,sender,updated FROM team_members WHERE active=1 ORDER BY name COLLATE NOCASE').all().map(m=>({...m,sender:m.sender?this.canonicalSender(m.sender):null}));
    const raw=this.db.prepare("SELECT m.sender,count(DISTINCT m.chat) groups,max(m.at) last FROM msgs m JOIN chats c ON c.id=m.chat WHERE m.mine=0 AND length(m.sender)=32 AND c.category='work' AND c.watch=1 GROUP BY m.sender ORDER BY max(m.at) DESC").all();
    const merged=new Map();for(const r of raw){const sender=this.canonicalSender(r.sender),p=merged.get(sender),groups=p?.chatSet||new Set();for(const c of this.db.prepare("SELECT DISTINCT m.chat FROM msgs m JOIN chats c ON c.id=m.chat WHERE m.sender=? AND c.category='work' AND c.watch=1").all(r.sender))groups.add(c.chat);if(!p||r.last>p.last)merged.set(sender,{...r,sender,sampleSender:r.sender,chatSet:groups});else p.chatSet=groups;}
    const candidates=[...merged.values()].map(p=>{
      const member=members.find(m=>this.canonicalSender(m.sender)===p.sender),label=this.db.prepare('SELECT name FROM participant_labels WHERE sender=?').get(p.sender)?.name;
      const recent=this.db.prepare("SELECT c.name,m.body FROM msgs m JOIN chats c ON c.id=m.chat WHERE m.sender=? AND c.category='work' AND c.watch=1 ORDER BY m.at DESC LIMIT 1").get(p.sampleSender);
      const role=this.db.prepare("SELECT role FROM participant_roles WHERE sender=? AND scope='*'").get(p.sender)?.role||'unknown';
      return {sender:p.sender,groups:p.chatSet.size,last:p.last,label:member?.name||label||'Perfil sem nome',group:recent?.name||'',excerpt:/\b(?:senha|password|token|api.key)\b/i.test(recent?.body||'')?'Trecho com dados de acesso: confira na conversa.':String(recent?.body||'').slice(0,180),role,memberId:member?.id||null};
    });
    return {members,candidates,unlinked:members.filter(x=>!x.sender).length};
  }
  saveTeam({id,name,sender}) {
    name=typeof name==='string'?name.trim():'';
    if(!name||name.length>80||/[\u0000-\u001f]/.test(name))throw Error('Nome inválido.');
    if(id!==undefined&&!/^[a-f0-9]{32}$/.test(id))throw Error('Colaborador inválido.');
    if(sender!==null&&sender!==undefined&&!/^[a-f0-9]{32}$/.test(sender))throw Error('Perfil inválido.');
    const prior=id?this.db.prepare('SELECT * FROM team_members WHERE id=? AND active=1').get(id):null;
    if(id&&!prior)throw Error('Colaborador não localizado.');
    id=id||key(randomUUID());sender=sender?this.canonicalSender(sender):null;
    if(sender&&!this.teamList().candidates.some(x=>x.sender===sender))throw Error('Escolha um perfil profissional disponível.');
    if(sender&&this.db.prepare('SELECT sender FROM team_members WHERE active=1 AND id!=? AND sender IS NOT NULL').all(id).some(m=>this.canonicalSender(m.sender)===sender))throw Error('Este perfil já pertence a outro colaborador.');
    return this.tx(()=>{
      if(prior?.sender&&prior.sender!==sender)this.db.prepare("DELETE FROM participant_roles WHERE sender=? AND scope='*' AND source=?").run(prior.sender,'team:'+id);
      this.db.prepare('INSERT INTO team_members VALUES(?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,sender=excluded.sender,active=1,updated=excluded.updated').run(id,name,sender,Date.now());
      if(sender)this.db.prepare("INSERT OR REPLACE INTO participant_roles VALUES(?,'*','agency',?)").run(sender,'team:'+id);
      this.db.exec("UPDATE chats SET dirty=1 WHERE kind='group'");return id;
    });
  }
  removeTeam(id) {
    if(!/^[a-f0-9]{32}$/.test(id))throw Error('Colaborador inválido.');
    return this.tx(()=>{
      const row=this.db.prepare('SELECT sender FROM team_members WHERE id=? AND active=1').get(id);if(!row)return false;
      if(row.sender)this.db.prepare("DELETE FROM participant_roles WHERE sender=? AND scope='*' AND source=?").run(row.sender,'team:'+id);
      this.db.prepare('UPDATE team_members SET active=0,updated=? WHERE id=?').run(Date.now(),id);
      this.db.exec("UPDATE chats SET dirty=1 WHERE kind='group'");return true;
    });
  }
  withRoles(chat,messages) {
    const aliases=new Map(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='aliases'").get()?this.db.prepare('SELECT k,v FROM aliases').all().map(x=>[x.k,x.v]):[]);
    const canonical=id=>{const seen=new Set();while(aliases.has(id)&&!seen.has(id)){seen.add(id);id=aliases.get(id);}return id;};
    const conflicts=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='identity_conflicts'").get()?new Set(this.db.prepare('SELECT sender FROM identity_conflicts').all().map(x=>x.sender)):new Set();
    const rows=this.db.prepare("SELECT * FROM participant_roles WHERE scope=? OR scope='*'").all(chat);
    return messages.map(m=>{
      const matches=rows.filter(r=>canonical(r.sender)===canonical(m.sender));
      const confirmedTeam=matches.filter(r=>r.scope==='*' && r.role==='agency' && r.source.startsWith('team:'));
      const scoped=confirmedTeam.length?confirmedTeam:matches.some(r=>r.scope===chat)?matches.filter(r=>r.scope===chat):matches;
      const roles=new Set(scoped.map(r=>r.role));
      return {...m,sender:conflicts.has(m.sender)?m.sender:canonical(m.sender),target:canonical(m.target),role:m.mine?'agency':conflicts.has(m.sender)?'unknown':roles.size===1?[...roles][0]:'unknown'};
    });
  }
  scan(now=Date.now()) {
    return this.tx(()=>{
      const lastFull=Number(this.meta('portfolioFullScanAt'))||0;
      if(!lastFull || now-lastFull>=revisaoCarteira.intervaloIntegralMs){
        this.db.exec("UPDATE chats SET dirty=1 WHERE kind='group' AND category='work' AND watch=1");
        this.meta('portfolioFullScanAt',now);
      }
      // The local monitor keeps its existing evidence; age is not a task transition.
      if(this.preservePortfolio!==true){
      const expiry=now-30*DAY;
      this.db.prepare('UPDATE chats SET dirty=1 WHERE id IN (SELECT DISTINCT chat FROM msgs WHERE at<?)').run(expiry);
      this.db.prepare('DELETE FROM msgs WHERE at<?').run(expiry);
      this.db.prepare('DELETE FROM cases WHERE opened<?').run(expiry);
      this.db.prepare('DELETE FROM deliveries WHERE at<?').run(expiry);
      }
      for (const c of this.db.prepare('SELECT * FROM chats WHERE dirty=1').all()) {
        const msgs=this.db.prepare("SELECT m.*,CASE WHEN length(j.text)>0 THEN 1 ELSE 0 END mediaText,CASE WHEN m.media=1 AND coalesce(j.status,'missing')!='done' THEN 1 ELSE 0 END mediaPending FROM msgs m LEFT JOIN media_jobs j ON j.chat=m.chat AND j.id=m.id WHERE m.chat=? ORDER BY m.at,m.rowid").all(c.id);
        const category=c.manual?c.category:classify(c.name,msgs.slice(-15).map(m=>m.body));
        this.db.prepare('UPDATE chats SET category=?,dirty=0 WHERE id=?').run(category,c.id);
        this.db.prepare('UPDATE cases SET active=0 WHERE chat=?').run(c.id);
        for (const {m,type,at,due} of derive(c,this.withRoles(c.id,msgs))) {
          this.db.prepare(`INSERT INTO cases(id,chat,mid,type,opened,ready,due) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=1,ready=excluded.ready,due=excluded.due`).run(key(JSON.stringify([c.id,m.id,type])),c.id,m.id,type,m.at,at,due??null);
          const id=key(JSON.stringify([c.id,m.id,type]));
          // Reclassification must not resurrect a user's resolved/snoozed item.
          const prior=this.db.prepare('SELECT x.done,d.mode,d.until FROM cases x LEFT JOIN local_decisions d ON d.case_id=x.id WHERE x.chat=? AND x.mid=? AND x.id!=? AND (x.done=1 OR d.mode IS NOT NULL) ORDER BY x.done DESC,d.until DESC LIMIT 1').get(c.id,m.id,id);
          if(prior?.done)this.db.prepare('UPDATE cases SET done=1 WHERE id=?').run(id);
          if(prior?.mode)this.db.prepare('INSERT OR IGNORE INTO local_decisions VALUES(?,?,?)').run(id,prior.mode,prior.until);

        }
      }
      this.meta('lastScan',now);
    });
  }
  detail(id) {
    if(this.db.prepare('SELECT 1 FROM excluded_rooms WHERE chat=?').get(id))return [];
    return this.db.prepare('SELECT id,body,mine,at FROM (SELECT rowid AS seq,id,body,mine,at FROM msgs WHERE chat=? ORDER BY at DESC,rowid DESC LIMIT 40) ORDER BY at,seq').all(id);
  }
  cases(){return this.db.prepare(`SELECT x.id,x.chat,x.type,x.opened,x.ready,x.due,x.notified,m.body,m.sender,m.mine,d.mode AS decision,d.until AS decisionUntil FROM cases x JOIN msgs m ON m.chat=x.chat AND m.id=x.mid LEFT JOIN local_decisions d ON d.case_id=x.id WHERE x.active=1 AND x.done=0 AND x.chat NOT IN (SELECT chat FROM excluded_rooms) ORDER BY x.ready, x.id`).all();}
  snapshot(now=Date.now()) {
    const items=this.cases(),reviews=items.filter(x=>x.type.startsWith('review_'));
    const analysis={status:reviews.length?'partial':'local_rules',method:'local_rules',reviewCount:reviews.length,authorCount:new Set(reviews.filter(x=>x.type==='review_author').map(x=>x.sender)).size,mediaCount:reviews.filter(x=>x.type==='review_media').length};
    analysis.media=mediaSummary(this.db);if(analysis.media.pending)analysis.status='partial';
    return {analysis,chats:this.db.prepare("SELECT id,coalesce(nullif(name,''),'Conversa sem nome') name,kind,category,manual,watch,ai,last FROM chats WHERE id NOT IN (SELECT chat FROM excluded_rooms) ORDER BY last DESC,name COLLATE NOCASE").all(),items,lastScan:Number(this.meta('lastScan'))||null,period:PERIOD,serverTime:now,lastDelivery:this.db.prepare('SELECT at,state,count FROM deliveries ORDER BY id DESC LIMIT 1').get()||null};
  }
  fresh(now) {
    return this.db.prepare(`SELECT x.id,x.type,c.name,x.due FROM cases x JOIN chats c ON c.id=x.chat LEFT JOIN local_decisions d ON d.case_id=x.id
    WHERE c.category='work' AND c.id NOT IN (SELECT chat FROM excluded_rooms) AND x.active=1 AND x.done=0 AND x.notified=0 AND x.type IN ('reply','promise','blocker') AND x.ready<=? AND coalesce(d.mode,'')!='resolvido' AND coalesce(d.until,0)<=? ORDER BY x.ready,x.id`).all(now,now);
  }
  async digest(send,now=Date.now()) {
    const fresh=this.fresh(now); if(!fresh.length) return 0;
    const counts={};for(const f of fresh) counts[f.type]=(counts[f.type]||0)+1;
    const clean=s=>(s||'Conversa sem nome').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,56);
    const msg=['Atendivo · Radar da agência',...Object.entries(counts).map(([t,n])=>labels[t]+': '+n),'',...fresh.slice(0,5).map(x=>'• '+clean(x.name)+' — '+labels[x.type]),...(fresh.length>5?['Outras pendências no painel.']:[]),'Abra a extensão para conferir a evidência.'].join('\n');
    // Reserva antes da chamada; em caso de confirmação ambígua, não duplica o alerta.
    const batch=this.tx(()=>{for(const f of fresh)this.db.prepare('UPDATE cases SET notified=1 WHERE id=?').run(f.id);
      return this.db.prepare("INSERT INTO deliveries(at,state,count) VALUES(?,'uncertain',?)").run(now,fresh.length).lastInsertRowid;});
    try {await send(msg);this.db.prepare("UPDATE deliveries SET state='sent' WHERE id=?").run(batch);} catch {return 0;}
    return fresh.length;
  }
  close(){this.db.close();}
}
